export { default as Backlinks } from './Backlinks.vue';
export { default as HtmlSource } from './HtmlSource.vue';
export { default as MarkdownSource } from './MarkdownSource.vue';
export { default as SourceDiff } from './SourceDiff.vue';

export const HTML_SOURCE_VIEWER_KEY = 'vaulter/html-source';
export const HTML_SOURCE_MIME_TYPES = ['text/html'] as const;

export const MARKDOWN_SOURCE_VIEWER_KEY = 'vaulter/markdown-source';
export const MARKDOWN_SOURCE_MIME_TYPES = ['text/markdown'] as const;
