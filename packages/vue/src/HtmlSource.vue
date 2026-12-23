<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  buildStaticTree,
  parseSourceEnvelope,
  renderStaticNodesToHtml,
  type BytePatch,
} from '@vaulter/html-source';
import SourceDiff from './SourceDiff.vue';

type ViewState = 'source' | 'preview' | 'excluded' | 'diff';

const props = defineProps<{
  sourceBytes: Uint8Array;
  authorized: boolean;
  isolatedModeSupported?: boolean;
  pendingPatches?: BytePatch[];
  staleReason?: string | null;
  baseRevision?: string;
  bufferVersion?: number;
}>();

const activeTab = ref<ViewState>('preview');

const envelope = computed(() => parseSourceEnvelope(props.sourceBytes));
const sourceText = computed(() => {
  if (!props.authorized) {
    return '';
  }
  if (envelope.value.encoding === 'unknown') {
    return '';
  }
  return envelope.value.lines.map((line) => line.text + line.eol).join('');
});

const staticResult = computed(() => {
  if (!props.authorized || envelope.value.encoding === 'unknown') {
    return { nodes: [], excluded: [], exceededBudget: false, nodeCount: 0, maxDepthSeen: 0 };
  }
  return buildStaticTree(sourceText.value);
});

const canRenderIsolatedPreview = computed(
  () =>
    props.authorized &&
    props.isolatedModeSupported !== false &&
    envelope.value.encoding === 'utf-8' &&
    !envelope.value.exceedsByteBudget &&
    !staticResult.value.exceededBudget,
);

const previewSrcDoc = computed(() => {
  const body = renderStaticNodesToHtml(staticResult.value.nodes);
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:;"></head><body>${body}</body></html>`;
});
</script>

<template>
  <section class="vaulter-html-source" data-viewer-key="vaulter/html-source">
    <header v-if="authorized" class="vaulter-html-tabs" role="tablist">
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'source'"
        @click="activeTab = 'source'"
      >
        Исходник
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'preview'"
        @click="activeTab = 'preview'"
      >
        Просмотр
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="activeTab === 'excluded'"
        @click="activeTab = 'excluded'"
      >
        Исключено из просмотра ({{ staticResult.excluded.length }})
      </button>
      <button
        v-if="(pendingPatches && pendingPatches.length > 0) || staleReason"
        type="button"
        role="tab"
        :aria-selected="activeTab === 'diff'"
        @click="activeTab = 'diff'"
      >
        Сравнение ({{ pendingPatches?.length ?? 0 }})
      </button>
    </header>

    <div v-if="!authorized" class="vaulter-html-denied">
      Недостаточно прав для чтения байтов исходника.
    </div>

    <div v-else-if="envelope.encoding === 'unknown'" class="vaulter-html-warning">
      Неизвестная кодировка. Предлагается преобразовать файл в отдельную копию UTF-8.
    </div>

    <div v-else-if="activeTab === 'source'" class="vaulter-html-panel" data-panel="source">
      <pre>{{ sourceText }}</pre>
    </div>

    <div v-else-if="activeTab === 'preview'" class="vaulter-html-panel" data-panel="preview">
      <iframe
        v-if="canRenderIsolatedPreview"
        sandbox=""
        referrerpolicy="no-referrer"
        :srcdoc="previewSrcDoc"
        title="Изолированный просмотр HTML"
      />
      <pre v-else>{{ sourceText }}</pre>
    </div>

    <div v-else-if="activeTab === 'diff'" class="vaulter-html-panel" data-panel="diff">
      <SourceDiff
        :patches="pendingPatches ?? []"
        :stale-reason="staleReason ?? null"
        :base-revision="baseRevision"
        :buffer-version="bufferVersion"
      />
    </div>

    <div v-else class="vaulter-html-panel" data-panel="excluded">
      <ul v-if="staticResult.excluded.length > 0">
        <li v-for="(item, idx) in staticResult.excluded" :key="idx">
          <strong>{{ item.kind }}</strong> ({{ item.path }}): {{ item.reason }}
        </li>
      </ul>
      <p v-else>Исключённых конструкций нет.</p>
    </div>
  </section>
</template>
