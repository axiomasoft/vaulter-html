<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  buildMarkdownSourceMap,
  inspectManagedConversion,
} from '@vaulter/markdown-source';

type ViewState = 'source' | 'blocks' | 'losses';

const props = defineProps<{
  sourceBytes: Uint8Array;
  mimeType: string;
  filename?: string;
  authorized: boolean;
  sourceRevision?: string | null;
  existingManagedCount?: number;
}>();

const emit = defineEmits<{
  (e: 'open-as-markdown', tabLocal: true): void;
  (e: 'confirm-managed-copy', payload: { sourceRevision: string | null }): void;
}>();

const activeTab = ref<ViewState>('source');
const openAsMarkdown = ref(false);
const confirmedCopy = ref(false);

const decoder = new TextDecoder('utf-8', { fatal: false });

const isMarkdownExt = computed(() => {
  const name = (props.filename ?? '').toLowerCase();
  return name.endsWith('.md') || name.endsWith('.markdown');
});

const sourceText = computed(() => {
  if (!props.authorized) {
    return '';
  }
  return decoder.decode(props.sourceBytes);
});

const sourceMap = computed(() => buildMarkdownSourceMap(props.sourceBytes));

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

function confirmCopy(): void {
  confirmedCopy.value = true;
  emit('confirm-managed-copy', { sourceRevision: props.sourceRevision ?? null });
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
        <button type="button" role="tab" :aria-selected="activeTab === 'losses'" @click="activeTab = 'losses'">
          Потери при импорте ({{ conversion.losses.length }})
        </button>
      </header>

      <div v-if="activeTab === 'source'" class="vaulter-markdown-panel" data-panel="source">
        <pre>{{ sourceText }}</pre>
      </div>

      <div v-else-if="activeTab === 'blocks'" class="vaulter-markdown-panel" data-panel="blocks">
        <ul>
          <li v-for="block in sourceMap.blocks" :key="block.index">
            <strong>{{ block.kind }}</strong> [{{ block.startByte }}..{{ block.endByte }})
            <span v-if="block.opaque"> (opaque)</span>
          </li>
        </ul>
      </div>

      <div v-else class="vaulter-markdown-panel" data-panel="losses">
        <ul v-if="conversion.losses.length > 0">
          <li v-for="(loss, idx) in conversion.losses" :key="idx">
            <strong>{{ loss.kind }}</strong> (line {{ loss.line }}): {{ loss.reason }}
          </li>
        </ul>
        <p v-else>Потерь при импорте в фиксированную схему TipTap нет.</p>
        <button v-if="!confirmedCopy" type="button" @click="confirmCopy">
          Создать отдельную управляемую копию
        </button>
        <p v-else>Копия подтверждена. Проекция готова для Hub.</p>
      </div>
    </template>
  </section>
</template>
