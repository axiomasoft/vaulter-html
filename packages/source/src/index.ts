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
