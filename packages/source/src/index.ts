export {
  DEFAULT_MAX_SOURCE_BYTES,
  hasUtf8Bom,
  parseSourceEnvelope,
  serializeSourceEnvelope,
  type EncodingKind,
  type LineEndingStyle,
  type LineEol,
  type SourceEnvelope,
  type SourceLine,
} from './envelope.js';

export {
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_NODES,
  buildStaticTree,
  renderStaticNodesToHtml,
  type ExcludedItem,
  type StaticNode,
  type StaticTreeResult,
} from './staticTree.js';

export {
  buildParseMap,
  byteToUtf16Offset,
  findSnippet,
  isValidByteBoundary,
  stripBom,
  utf16ToByteOffset,
  validateByteSpan,
  type BuildParseMapOptions,
  type ByteSpan,
  type IndivisibleToken,
  type ParseMap,
  type ParseMapElement,
  type SnippetMatchResult,
} from './map.js';

export {
  applyPatches,
  invertPatches,
  validatePatchSet,
  type ApplyPatchOptions,
  type ApplyPatchResult,
  type BytePatch,
  type ExpectedVersions,
  type PatchError,
  type PatchErrorCode,
  type PatchSet,
  type PatchValidationResult,
} from './patches.js';

export {
  compileOps,
  type CompileContext,
  type CompileOpsErrorCode,
  type CompileOpsResult,
  type HtmlOp,
} from './commands.js';

export {
  resolveSelection,
  type SelectionErrorCode,
  type SelectionRequest,
  type SelectionResult,
} from './selection.js';
