export {
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  inlineImagesForSingleFile,
  type ExportDiagnostic,
  type SingleFileExportOptions,
  type SingleFileExportResult,
} from './singleFile.js';

export {
  ALLOWED_IR_NODE_TYPES,
  DEFAULT_MAX_IR_DEPTH,
  buildSemanticIrFromStaticTree,
  convertHtmlToDocxViaAdapter,
  normalizeIr,
  type DocxAdapter,
  type SemanticIrDocument,
  type SemanticIrNode,
  type SemanticIrNodeType,
} from './document.js';
