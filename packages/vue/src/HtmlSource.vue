<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  applyPatches,
  buildStaticTree,
  parseSourceEnvelope,
  renderStaticNodesToHtml,
  type BytePatch,
} from '@vaulter/html-source';
import SourceDiff from './SourceDiff.vue';

type ViewState = 'source' | 'preview' | 'excluded' | 'diff';

const props = withDefaults(
  defineProps<{
    sourceBytes: Uint8Array;
    authorized: boolean;
    editable?: boolean;
    isolatedModeSupported?: boolean;
    pendingPatches?: BytePatch[];
    staleReason?: string | null;
    baseRevision?: string;
    bufferVersion?: number;
    etag?: string | null;
  }>(),
  {
    editable: true,
    isolatedModeSupported: true,
  },
);

const emit = defineEmits<{
  (e: 'update:sourceBytes', bytes: Uint8Array): void;
  (e: 'save', payload: { sourceText: string; sourceBytes: Uint8Array; etag: string | null }): void;
  (e: 'patches-applied', payload: { bytes: Uint8Array; inversePatches: BytePatch[]; nextBufferVersion: number }): void;
  (e: 'patches-rejected'): void;
}>();

const utf8Encoder = new TextEncoder();
const UTF8_BOM = new Uint8Array([0xef, 0xbb, 0xbf]);

const activeTab = ref<ViewState>('preview');
const draftText = ref('');
const dirty = ref(false);
const patchError = ref<string | null>(null);

const envelope = computed(() => parseSourceEnvelope(props.sourceBytes));

const initialSourceText = computed(() => {
  if (!props.authorized || envelope.value.encoding === 'unknown') {
    return '';
  }
  return envelope.value.lines.map((line) => line.text + line.eol).join('');
});

watch(
  initialSourceText,
  (next) => {
    draftText.value = next;
    dirty.value = false;
    patchError.value = null;
  },
  { immediate: true },
);

const effectiveBytes = computed(() => {
  if (!dirty.value) {
    return props.sourceBytes;
  }
  const encoded = utf8Encoder.encode(draftText.value);
  if (envelope.value.bom) {
    const out = new Uint8Array(3 + encoded.byteLength);
    out.set(UTF8_BOM, 0);
    out.set(encoded, 3);
    return out;
  }
  return encoded;
});

const staticResult = computed(() => {
  if (!props.authorized || envelope.value.encoding === 'unknown') {
    return { nodes: [], excluded: [], exceededBudget: false, nodeCount: 0, maxDepthSeen: 0 };
  }
  return buildStaticTree(draftText.value);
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

function handleInput(event: Event): void {
  const target = event.target as HTMLTextAreaElement;
  draftText.value = target.value;
  dirty.value = draftText.value !== initialSourceText.value;
}

function handleSave(): void {
  if (!props.authorized || envelope.value.encoding === 'unknown') {
    return;
  }
  const bytes = effectiveBytes.value;
  emit('update:sourceBytes', bytes);
  emit('save', {
    sourceText: draftText.value,
    sourceBytes: bytes,
    etag: props.etag ?? null,
  });
  dirty.value = false;
}

function handleCommitPatches(payload: { acceptedPatches: BytePatch[] }): void {
  patchError.value = null;
  const rev = props.baseRevision ?? 'rev-0';
  const bufVer = props.bufferVersion ?? 0;
  const res = applyPatches(
    effectiveBytes.value,
    {
      workspaceId: 'local',
      resourceId: 'local',
      baseRevision: rev,
      operationId: `ui-${Date.now()}`,
      bufferVersion: bufVer,
      patches: payload.acceptedPatches,
    },
    { baseRevision: rev, bufferVersion: bufVer },
  );

  if (!res.ok) {
    patchError.value = res.error.message;
    return;
  }

  const nextEnv = parseSourceEnvelope(res.bytes);
  draftText.value = nextEnv.lines.map((l) => l.text + l.eol).join('');
  dirty.value = true;
  emit('update:sourceBytes', res.bytes);
  emit('patches-applied', {
    bytes: res.bytes,
    inversePatches: res.inversePatches,
    nextBufferVersion: res.nextBufferVersion,
  });
}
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

      <div v-if="editable !== false && envelope.encoding === 'utf-8'" class="vaulter-html-toolbar">
        <button
          type="button"
          class="vaulter-btn-primary"
          data-action="save-source"
          :disabled="!dirty"
          @click="handleSave"
        >
          Сохранить
        </button>
      </div>
    </header>

    <div v-if="!authorized" class="vaulter-html-denied">
      Недостаточно прав для чтения байтов исходника.
    </div>

    <div v-else-if="envelope.encoding === 'unknown'" class="vaulter-html-warning">
      Неизвестная кодировка. Предлагается преобразовать файл в отдельную копию UTF-8.
    </div>

    <div v-else-if="activeTab === 'source'" class="vaulter-html-panel" data-panel="source">
      <textarea
        v-if="editable !== false"
        class="vaulter-html-editor"
        :value="draftText"
        aria-label="HTML исходник"
        spellcheck="false"
        @input="handleInput"
      />
      <pre v-else>{{ draftText }}</pre>
    </div>

    <div v-else-if="activeTab === 'preview'" class="vaulter-html-panel" data-panel="preview">
      <iframe
        v-if="canRenderIsolatedPreview"
        sandbox=""
        referrerpolicy="no-referrer"
        :srcdoc="previewSrcDoc"
        title="Изолированный просмотр HTML"
      />
      <pre v-else>{{ draftText }}</pre>
    </div>

    <div v-else-if="activeTab === 'diff'" class="vaulter-html-panel" data-panel="diff">
      <p v-if="patchError" class="vaulter-html-diff-conflict" role="alert">{{ patchError }}</p>
      <SourceDiff
        :patches="pendingPatches ?? []"
        :stale-reason="staleReason ?? null"
        :base-revision="baseRevision"
        :buffer-version="bufferVersion"
        @commit="handleCommitPatches"
        @reject-all="emit('patches-rejected')"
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
