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
  DEFAULT_MAX_DATA_URI_BYTES,
  DEFAULT_MAX_DEPTH,
  DEFAULT_MAX_NODES,
  buildStaticTree,
  decodeStrictBase64,
  isSafeRasterDataUri,
  renderStaticNodesToHtml,
  type ExcludedItem,
  type StaticNode,
  type StaticTreeOptions,
  type StaticTreeResult,
} from './staticTree.js';

export {
  buildParseMap,
  buildUtf16ToByteTable,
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

export {
  DEFAULT_MAX_RANGES,
  DEFAULT_MAX_TOKEN_PAIRS,
  applyRangeEdits,
  diffToBaseRanges,
  isValidTextBoundary,
  isValidUtf8Boundary,
  restoreLeadingBom,
  stripLeadingBom,
  validateWitness,
  type BaseRangesOptions,
  type DiffResult,
  type RangeEdit,
  type StrippedEnvelope,
  type WitnessValidationResult,
} from './merge/baseRanges.js';

export {
  detectHtmlStructuralConflicts,
  detectMarkdownUnitConflicts,
  findMarkdownProtectedUnits,
  type ProtectedUnit,
  type SemanticConflict,
} from './merge/semanticUnits.js';

export {
  mergeThreeWaySource,
  type MergeCandidate,
  type MergeConflict,
  type MergeSnapshot,
  type ThreeWayMergeInput,
  type ThreeWayMergeResult,
} from './merge/threeWay.js';
