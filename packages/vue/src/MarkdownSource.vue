<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  buildMarkdownSourceMap,
  extractWikiTargets,
  inspectManagedConversion,
  resolveWikiLinks,
  spliceBlock,
  type TipTapDocument,
  type WikiNoteDescriptor,
} from '@vaulter/markdown-source';

type ViewState = 'source' | 'blocks' | 'links' | 'losses';

const props = withDefaults(
  defineProps<{
    sourceBytes: Uint8Array;
    mimeType: string;
    filename?: string;
    authorized: boolean;
    editable?: boolean;
    sourceRevision?: string | null;
    existingManagedCount?: number;
    workspaceId?: string;
    workspaceNotes?: WikiNoteDescriptor[];
    etag?: string | null;
  }>(),
  {
    editable: true,
  },
);

const emit = defineEmits<{
  (e: 'open-as-markdown', tabLocal: true): void;
  (e: 'confirm-managed-copy', payload: { sourceRevision: string | null; document?: TipTapDocument }): void;
  (e: 'update:sourceBytes', bytes: Uint8Array): void;
  (e: 'save', payload: { sourceText: string; sourceBytes: Uint8Array; etag: string | null }): void;
  (e: 'open-wiki-target', payload: { noteId: string; fragment: string | null }): void;
}>();

const activeTab = ref<ViewState>('source');
const openAsMarkdown = ref(false);
const confirmedCopy = ref(false);
const editingBlockIndex = ref<number | null>(null);
const blockDraft = ref('');

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });
const UTF8_BOM = new Uint8Array([0xef, 0xbb, 0xbf]);

const currentBytes = ref<Uint8Array>(props.sourceBytes);
const dirty = ref(false);

watch(
  () => props.sourceBytes,
  (next) => {
    currentBytes.value = next;
    dirty.value = false;
  },
);

const isMarkdownExt = computed(() => {
  const name = (props.filename ?? '').toLowerCase();
  return name.endsWith('.md') || name.endsWith('.markdown');
});

const sourceMap = computed(() => buildMarkdownSourceMap(currentBytes.value));

const sourceText = computed(() => {
  if (!props.authorized) {
    return '';
  }
  const bytes = sourceMap.value.hasBom ? currentBytes.value.subarray(3) : currentBytes.value;
  return decoder.decode(bytes);
});

const wikiLinks = computed(() => {
  if (!props.authorized) {
    return [];
  }
  const extracted = extractWikiTargets(sourceText.value);
  return resolveWikiLinks(
    extracted,
    props.workspaceId ?? 'default',
    props.workspaceNotes ?? [],
    () => true,
  );
});

const conversion = computed(() =>
  inspectManagedConversion(sourceMap.value, {
    confirmed: confirmedCopy.value,
    sourceRevision: props.sourceRevision ?? null,
    existingManagedCount: props.existingManagedCount ?? 0,
    sourceText: sourceText.value,
  }),
);

const canOfferMarkdown = computed(
  () =>
    props.authorized &&
    props.mimeType.toLowerCase().trim() === 'text/plain' &&
    isMarkdownExt.value &&
    !openAsMarkdown.value,
);

function enableMarkdownForTab(): void {
  openAsMarkdown.value = true;
  emit('open-as-markdown', true);
}

function handleSourceEdit(event: Event): void {
  const target = event.target as HTMLTextAreaElement;
  const encoded = encoder.encode(target.value);
  if (sourceMap.value.hasBom) {
    const out = new Uint8Array(3 + encoded.byteLength);
    out.set(UTF8_BOM, 0);
    out.set(encoded, 3);
    currentBytes.value = out;
  } else {
    currentBytes.value = encoded;
  }
  dirty.value = true;
}

function startBlockEdit(blockIndex: number): void {
  const block = sourceMap.value.blocks[blockIndex];
  if (!block) return;
  editingBlockIndex.value = blockIndex;
  blockDraft.value = decoder.decode(currentBytes.value.subarray(block.startByte, block.endByte));
}

function applyBlockSplice(): void {
  if (editingBlockIndex.value === null) return;
  const res = spliceBlock(currentBytes.value, sourceMap.value, editingBlockIndex.value, blockDraft.value);
  if (res.ok) {
    currentBytes.value = res.bytes;
    dirty.value = true;
    emit('update:sourceBytes', res.bytes);
  }
  editingBlockIndex.value = null;
}

function handleSave(): void {
  if (!props.authorized) return;
  emit('update:sourceBytes', currentBytes.value);
  emit('save', {
    sourceText: sourceText.value,
    sourceBytes: currentBytes.value,
    etag: props.etag ?? null,
  });
  dirty.value = false;
}

function confirmCopy(): void {
  confirmedCopy.value = true;
  const confirmed = inspectManagedConversion(sourceMap.value, {
    confirmed: true,
    sourceRevision: props.sourceRevision ?? null,
    existingManagedCount: props.existingManagedCount ?? 0,
    sourceText: sourceText.value,
  });
  emit('confirm-managed-copy', {
    sourceRevision: props.sourceRevision ?? null,
    document: confirmed.hubProjection?.document,
  });
}
</script>

<template>
  <section class="vaulter-markdown-source" data-viewer-key="vaulter/markdown-source">
    <div v-if="!authorized" class="vaulter-markdown-denied">
      Недостаточно прав для чтения байтов исходника.
    </div>

    <template v-else>
      <div v-if="canOfferMarkdown" class="vaulter-markdown-offer">
        <span>Файл открыт как text/plain.</span>
        <button type="button" @click="enableMarkdownForTab">
          Открыть как Markdown
        </button>
      </div>

      <header class="vaulter-markdown-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="activeTab === 'source'" @click="activeTab = 'source'">
          Исходник
        </button>
        <button type="button" role="tab" :aria-selected="activeTab === 'blocks'" @click="activeTab = 'blocks'">
          Блоки ({{ sourceMap.blocks.length }})
        </button>
        <button type="button" role="tab" :aria-selected="activeTab === 'links'" @click="activeTab = 'links'">
          Вики-ссылки ({{ wikiLinks.length }})
        </button>
        <button type="button" role="tab" :aria-selected="activeTab === 'losses'" @click="activeTab = 'losses'">
          Потери при импорте ({{ conversion.losses.length }})
        </button>
        <div v-if="editable !== false" class="vaulter-markdown-toolbar">
          <button
            type="button"
            class="vaulter-btn-primary"
            data-action="save-markdown"
            :disabled="!dirty"
            @click="handleSave"
          >
            Сохранить
          </button>
        </div>
      </header>

      <div v-if="activeTab === 'source'" class="vaulter-markdown-panel" data-panel="source">
        <textarea
          v-if="editable !== false"
          class="vaulter-markdown-editor"
          :value="sourceText"
          aria-label="Markdown исходник"
          spellcheck="false"
          @input="handleSourceEdit"
        />
        <pre v-else>{{ sourceText }}</pre>
      </div>

      <div v-else-if="activeTab === 'blocks'" class="vaulter-markdown-panel" data-panel="blocks">
        <ul>
          <li v-for="block in sourceMap.blocks" :key="block.index">
            <strong>{{ block.kind }}</strong> [{{ block.startByte }}..{{ block.endByte }})
            <span v-if="block.opaque"> (opaque)</span>
            <button
              v-if="editable !== false && !block.opaque"
              type="button"
              :data-splice-block="block.index"
              @click="startBlockEdit(block.index)"
            >
              Изменить блок
            </button>
            <div v-if="editingBlockIndex === block.index">
              <textarea v-model="blockDraft" class="vaulter-markdown-editor" rows="3" />
              <button type="button" data-action="apply-splice" @click="applyBlockSplice">
                Вставить блок
              </button>
            </div>
          </li>
        </ul>
      </div>

      <div v-else-if="activeTab === 'links'" class="vaulter-markdown-panel" data-panel="links">
        <ul v-if="wikiLinks.length > 0">
          <li v-for="(resolved, idx) in wikiLinks" :key="idx">
            <button
              v-if="resolved.status === 'resolved' && resolved.candidates[0]"
              type="button"
              @click="emit('open-wiki-target', { noteId: resolved.candidates[0].id, fragment: resolved.link.fragment })"
            >
              {{ resolved.link.alias || resolved.link.target }}
              <span v-if="resolved.link.fragment">#{{ resolved.link.fragment }}</span>
            </button>
            <span v-else>{{ resolved.link.raw }} — {{ resolved.message ?? resolved.status }}</span>
          </li>
        </ul>
        <p v-else>Вики-ссылок не найдено.</p>
      </div>

      <div v-else class="vaulter-markdown-panel" data-panel="losses">
        <ul v-if="conversion.losses.length > 0">
          <li v-for="(loss, idx) in conversion.losses" :key="idx">
            <strong>{{ loss.kind }}</strong> (line {{ loss.line }}): {{ loss.reason }}
          </li>
        </ul>
        <p v-else>Потерь при импорте в фиксированную схему TipTap нет.</p>
        <button v-if="!confirmedCopy" type="button" data-action="confirm-managed" @click="confirmCopy">
          Создать отдельную управляемую копию
        </button>
        <p v-else>Копия подтверждена. Проекция готова для Hub.</p>
      </div>
    </template>
  </section>
</template>
