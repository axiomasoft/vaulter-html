<?php

declare(strict_types=1);

namespace Vaulter\Html\Http;

use Closure;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use JsonException;
use Packman\Attributes\Internal;
use Vaulter\Drive\Exceptions\Nodes\NodeNotFoundException;
use Vaulter\Drive\Http\Support\NodeRequestContext;
use Vaulter\Html\Operations\HtmlSourceOperations;

/**
 * HTTP v1 controller for Vaulter HTML & Markdown Source documents.
 *
 * Emits RFC 9457 `application/problem+json` error envelopes with `Cache-Control: private, no-store`
 * and `X-Vaulter-Api-Version: 1`, enforces strong ETag (`If-Match` / `X-Vaulter-If-Match`),
 * strict body limits (`413`), and 404 masking for unauthorized or missing nodes.
 */
#[Internal]
final readonly class HtmlDocumentController
{
    public function __construct(
        private NodeRequestContext $contexts,
        private HtmlSourceOperations $operations,
        private Repository $config,
    ) {}

    public function showSource(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $data = $this->operations->readSource($context, $node);

            return $this->okResponse($data, 200, $data['etag']);
        });
    }

    public function updateSource(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $maxBody = $this->maxSourceBytes() + 65_536;
            $payload = $this->decodeJsonBody($request, $maxBody);

            $source = $payload['source'] ?? null;
            if (!is_string($source)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "source" must be a UTF-8 string.');
            }

            $data = $this->operations->updateSource(
                context: $context,
                nodeId: $node,
                source: $source,
                ifMatch: $this->readIfMatch($request),
                idempotencyKey: $this->readIdempotencyKey($request),
            );

            return $this->okResponse($data, 200, $data['etag']);
        });
    }

    public function applyPatches(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $payload = $this->decodeJsonBody($request, $this->maxPatchBodyBytes());

            $operationId = $payload['operation_id'] ?? $payload['operationId'] ?? $this->readIdempotencyKey($request);
            if (!is_string($operationId) || trim($operationId) === '' || strlen($operationId) > 255) {
                throw new HtmlProblem('invalid_request', 422, 'Field "operation_id" must be a non-empty string up to 255 bytes.');
            }

            $rawPatches = $payload['patches'] ?? null;
            if (!is_array($rawPatches) || !array_is_list($rawPatches)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "patches" must be a list of byte patch objects.');
            }

            $patches = [];
            foreach ($rawPatches as $index => $item) {
                if (
                    !is_array($item)
                    || !is_int($item['from'] ?? null)
                    || !is_int($item['to'] ?? null)
                    || !is_string($item['expected'] ?? null)
                    || !is_string($item['text'] ?? null)
                ) {
                    throw new HtmlProblem(
                        'invalid_request',
                        422,
                        sprintf('Patch entry %d must include integer from/to and string expected/text.', $index),
                    );
                }
                $patches[] = [
                    'from' => $item['from'],
                    'to' => $item['to'],
                    'expected' => $item['expected'],
                    'text' => $item['text'],
                ];
            }

            $data = $this->operations->applyPatches(
                context: $context,
                nodeId: $node,
                operationId: trim($operationId),
                patches: $patches,
                ifMatch: $this->readIfMatch($request),
            );

            return $this->okResponse($data, 200, $data['etag']);
        });
    }

    public function commitMerge(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $payload = $this->decodeJsonBody($request, $this->maxSourceBytes() + 131_072);

            $operationId = $payload['operation_id'] ?? $payload['operationId'] ?? $this->readIdempotencyKey($request);
            if (!is_string($operationId) || trim($operationId) === '' || strlen($operationId) > 255) {
                throw new HtmlProblem('invalid_request', 422, 'Field "operation_id" must be a non-empty string up to 255 bytes.');
            }

            $candidateSource = $payload['candidate_source'] ?? $payload['candidateSource'] ?? null;
            if (!is_string($candidateSource)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "candidate_source" must be a UTF-8 string.');
            }

            $rawAssets = $payload['merged_assets'] ?? $payload['mergedAssets'] ?? [];
            if (!is_array($rawAssets)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "merged_assets" must be a map of relative path to digest.');
            }

            /** @var array<string, string> $mergedAssets */
            $mergedAssets = [];
            foreach ($rawAssets as $key => $val) {
                if (!is_string($key) || !is_string($val)) {
                    throw new HtmlProblem('invalid_request', 422, 'Each entry in "merged_assets" must map a string path to a string digest.');
                }
                $mergedAssets[$key] = $val;
            }

            $expectedRemoteRaw = $payload['expected_remote'] ?? $payload['expectedRemote'] ?? null;
            if ($expectedRemoteRaw !== null && !is_int($expectedRemoteRaw)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "expected_remote" must be a non-negative integer.');
            }

            $claimedDigest = $payload['plan_digest'] ?? $payload['planDigest'] ?? null;
            if ($claimedDigest !== null && !is_string($claimedDigest)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "plan_digest" must be a string when supplied.');
            }

            $data = $this->operations->commitMerge(
                context: $context,
                nodeId: $node,
                operationId: trim($operationId),
                candidateSource: $candidateSource,
                mergedAssets: $mergedAssets,
                ifMatch: $this->readIfMatch($request),
                expectedRemote: $expectedRemoteRaw,
                claimedPlanDigest: $claimedDigest,
            );

            return $this->okResponse($data, $data['httpStatus'], $data['etag']);
        });
    }

    public function showManifest(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $revParam = $request->query('revision');
            $revision = null;
            if ($revParam !== null) {
                if (!is_string($revParam) || !ctype_digit($revParam)) {
                    throw new HtmlProblem('invalid_request', 422, 'Query parameter "revision" must be a non-negative integer.');
                }
                $revision = (int) $revParam;
            }

            $manifest = $this->operations->readAssetManifest($context, $node, $revision);

            return $this->okResponse([
                'node_id' => $node,
                'manifest' => $manifest,
            ]);
        });
    }

    public function storeManifest(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $payload = $this->decodeJsonBody($request, $this->maxPatchBodyBytes());

            $idempotencyKey = $this->readIdempotencyKey($request)
                ?? (is_string($payload['idempotency_key'] ?? null) ? $payload['idempotency_key'] : null);
            if ($idempotencyKey === null || trim($idempotencyKey) === '' || strlen($idempotencyKey) > 255) {
                throw new HtmlProblem('invalid_request', 422, 'Idempotency-Key header or "idempotency_key" field is required.');
            }

            $expectedRevision = $payload['expected_revision'] ?? $payload['expectedRevision'] ?? null;
            if (!is_int($expectedRevision) || $expectedRevision < 0) {
                throw new HtmlProblem('invalid_request', 422, 'Field "expected_revision" must be a non-negative integer.');
            }

            $rawEntries = $payload['entries'] ?? null;
            if (!is_array($rawEntries) || !array_is_list($rawEntries)) {
                throw new HtmlProblem('invalid_request', 422, 'Field "entries" must be a list of asset manifest entries.');
            }

            $entries = [];
            foreach ($rawEntries as $index => $entry) {
                if (
                    !is_array($entry)
                    || !is_string($entry['assetId'] ?? null)
                    || !is_string($entry['relativeName'] ?? null)
                    || !is_string($entry['blobRef'] ?? null)
                    || !is_string($entry['digest'] ?? null)
                    || !is_string($entry['mime'] ?? null)
                    || !is_int($entry['size'] ?? null)
                    || $entry['size'] < 0
                ) {
                    throw new HtmlProblem(
                        'invalid_request',
                        422,
                        sprintf('Asset manifest entry %d is missing required fields.', $index),
                    );
                }

                $normalized = [
                    'assetId' => $entry['assetId'],
                    'relativeName' => $entry['relativeName'],
                    'blobRef' => $entry['blobRef'],
                    'digest' => $entry['digest'],
                    'mime' => $entry['mime'],
                    'size' => $entry['size'],
                ];
                $rawBlobId = $entry['blobId'] ?? $entry['blob_id'] ?? null;
                if (is_int($rawBlobId) || is_string($rawBlobId)) {
                    $normalized['blobId'] = $rawBlobId;
                }
                if (is_bool($entry['required'] ?? null)) {
                    $normalized['required'] = $entry['required'];
                }
                $entries[] = $normalized;
            }

            $data = $this->operations->pinAssetManifest(
                context: $context,
                nodeId: $node,
                expectedRevision: $expectedRevision,
                entries: $entries,
                idempotencyKey: trim($idempotencyKey),
            );

            return $this->okResponse($data, $data['httpStatus']);
        });
    }

    public function listBacklinks(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);

            $limitParam = $request->query('limit', '50');
            $offsetParam = $request->query('offset', '0');
            $cursorParam = $request->query('cursor');

            if (!is_string($limitParam) || !ctype_digit($limitParam) || (int) $limitParam < 1) {
                throw new HtmlProblem('invalid_request', 422, 'Query parameter "limit" must be a positive integer.');
            }
            if (!is_string($offsetParam) || !ctype_digit($offsetParam)) {
                throw new HtmlProblem('invalid_request', 422, 'Query parameter "offset" must be a non-negative integer.');
            }
            if ($cursorParam !== null && (!is_string($cursorParam) || strlen($cursorParam) > 512)) {
                throw new HtmlProblem('invalid_request', 422, 'Query parameter "cursor" is invalid.');
            }

            $data = $this->operations->listBacklinks(
                context: $context,
                nodeId: $node,
                limit: (int) $limitParam,
                offset: (int) $offsetParam,
                cursor: $cursorParam,
            );

            return $this->okResponse($data);
        });
    }

    public function convertManaged(Request $request, string $node): JsonResponse
    {
        return $this->respond($request, function () use ($request, $node): JsonResponse {
            $context = $this->contexts->resolve($request, $node);
            $payload = $request->getContent() === ''
                ? []
                : $this->decodeJsonBody($request, 65_536);

            $confirmed = ($payload['confirmed'] ?? false) === true;
            $name = is_string($payload['name'] ?? null) ? $payload['name'] : null;
            $parentId = is_string($payload['parent_id'] ?? null) ? $payload['parent_id'] : null;

            $data = $this->operations->convertToManagedDocument(
                context: $context,
                nodeId: $node,
                confirmed: $confirmed,
                name: $name,
                parentId: $parentId,
            );

            $status = $data['status'] === 'created' ? 201 : 200;

            return $this->okResponse($data, $status);
        });
    }

    /**
     * @return array<string, mixed>
     */
    private function decodeJsonBody(Request $request, int $maxBytes): array
    {
        $raw = $request->getContent();
        if (strlen($raw) > $maxBytes) {
            throw new HtmlProblem(
                problemCode: 'payload_too_large',
                status: 413,
                detail: sprintf('Request body exceeds maximum allowed size of %d bytes.', $maxBytes),
            );
        }

        try {
            $decoded = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new HtmlProblem('invalid_json', 400, 'Request body must be valid JSON.');
        }

        if (!is_array($decoded) || array_is_list($decoded)) {
            throw new HtmlProblem('invalid_request', 422, 'Request body must be a JSON object.');
        }

        /** @var array<string, mixed> $decoded */
        return $decoded;
    }

    private function readIfMatch(Request $request): ?string
    {
        $primary = $request->header('If-Match');
        if (is_string($primary) && trim($primary) !== '') {
            return trim($primary);
        }

        $fallback = $request->header('X-Vaulter-If-Match');

        return is_string($fallback) && trim($fallback) !== '' ? trim($fallback) : null;
    }

    private function readIdempotencyKey(Request $request): ?string
    {
        $header = $request->header('Idempotency-Key');

        return is_string($header) && trim($header) !== '' ? trim($header) : null;
    }

    /**
     * @param array<string, mixed> $data
     */
    private function okResponse(array $data, int $status = 200, ?string $etag = null): JsonResponse
    {
        $response = response()->json(['data' => $data], $status, [
            'Cache-Control' => 'private, no-store',
            'X-Vaulter-Api-Version' => '1',
        ]);

        if ($etag !== null && $etag !== '') {
            $response->setEtag($etag);
        }

        return $response;
    }

    /**
     * @param Closure(): JsonResponse $call
     */
    private function respond(Request $request, Closure $call): JsonResponse
    {
        try {
            return $call();
        } catch (NodeNotFoundException) {
            return $this->problemResponse($request, new HtmlProblem('resource_unavailable', 404, 'Resource is unavailable.'));
        } catch (HtmlProblem $problem) {
            return $this->problemResponse($request, $problem);
        }
    }

    private function problemResponse(Request $request, HtmlProblem $problem): JsonResponse
    {
        $requestId = $request->header('X-Request-Id');
        $resolvedRequestId = is_string($requestId) && $requestId !== '' ? $requestId : (string) Str::ulid();

        return response()->json([
            'type' => 'urn:vaulter:html:problem:'.$problem->problemCode,
            'title' => $problem->title(),
            'status' => $problem->status,
            'code' => $problem->problemCode,
            'detail' => $problem->detail,
            'retryable' => $problem->retryable,
            'request_id' => $resolvedRequestId,
            'meta' => $problem->meta,
        ], $problem->status, [
            'Content-Type' => 'application/problem+json',
            'Cache-Control' => 'private, no-store',
            'X-Vaulter-Api-Version' => '1',
        ]);
    }

    private function maxSourceBytes(): int
    {
        $configured = $this->config->get('vaulter-html.max_source_bytes', 4_194_304);

        return is_int($configured) && $configured > 0 ? $configured : 4_194_304;
    }

    private function maxPatchBodyBytes(): int
    {
        $configured = $this->config->get('vaulter-html.max_patch_body_bytes', 1_048_576);

        return is_int($configured) && $configured > 0 ? $configured : 1_048_576;
    }
}
