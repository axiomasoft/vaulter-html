<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { BytePatch } from '@vaulter/html-source';

const props = defineProps<{
  patches: BytePatch[];
  staleReason?: string | null;
  baseRevision?: string;
  bufferVersion?: number;
}>();

const emit = defineEmits<{
  (e: 'accept-patch', payload: { index: number; patch: BytePatch }): void;
  (e: 'reject-patch', payload: { index: number; patch: BytePatch }): void;
  (e: 'commit', payload: { acceptedPatches: BytePatch[]; rejectedIndices: number[] }): void;
  (e: 'reject-all'): void;
}>();

type PatchDecision = 'accepted' | 'rejected';

const decisions = ref<Record<number, PatchDecision>>({});

watch(
  () => props.patches,
  (next) => {
    const map: Record<number, PatchDecision> = {};
    for (let i = 0; i < next.length; i++) {
      map[i] = 'accepted';
    }
    decisions.value = map;
  },
  { immediate: true },
);

const acceptedPatches = computed(() =>
  props.patches.filter((_, idx) => (decisions.value[idx] ?? 'accepted') === 'accepted'),
);

const rejectedIndices = computed(() =>
  props.patches
    .map((_, idx) => idx)
    .filter((idx) => (decisions.value[idx] ?? 'accepted') === 'rejected'),
);

function setDecision(idx: number, state: PatchDecision): void {
  decisions.value = { ...decisions.value, [idx]: state };
  const patch = props.patches[idx];
  if (!patch) return;
  if (state === 'accepted') {
    emit('accept-patch', { index: idx, patch });
  } else {
    emit('reject-patch', { index: idx, patch });
  }
}

function acceptAll(): void {
  const map: Record<number, PatchDecision> = {};
  for (let i = 0; i < props.patches.length; i++) {
    map[i] = 'accepted';
  }
  decisions.value = map;
}

function rejectAll(): void {
  const map: Record<number, PatchDecision> = {};
  for (let i = 0; i < props.patches.length; i++) {
    map[i] = 'rejected';
  }
  decisions.value = map;
  emit('reject-all');
}

function commitSelected(): void {
  if (props.staleReason) {
    return;
  }
  emit('commit', {
    acceptedPatches: acceptedPatches.value,
    rejectedIndices: rejectedIndices.value,
  });
}
</script>

<template>
  <section class="vaulter-html-source-diff" data-component="source-diff">
    <div v-if="staleReason" class="vaulter-html-diff-conflict" role="alert">
      <strong>Конфликт версий:</strong> {{ staleReason }}.
      Черновик сохранён; автоматический повтор отключён.
    </div>

    <p v-if="baseRevision !== undefined || bufferVersion !== undefined" class="vaulter-html-diff-meta">
      <span v-if="baseRevision !== undefined">База: {{ baseRevision }}</span>
      <span v-if="bufferVersion !== undefined"> · Буфер: v{{ bufferVersion }}</span>
    </p>

    <ul v-if="patches.length > 0" class="vaulter-html-diff-list">
      <li
        v-for="(patch, idx) in patches"
        :key="idx"
        class="vaulter-html-diff-item"
        :data-decision="decisions[idx] ?? 'accepted'"
      >
        <span class="vaulter-html-diff-range">[{{ patch.from }}, {{ patch.to }})</span>
        <del class="vaulter-html-diff-old">{{ patch.expected }}</del>
        <ins class="vaulter-html-diff-new">{{ patch.text }}</ins>
        <div class="vaulter-html-diff-item-controls">
          <button
            type="button"
            data-action="accept"
            :aria-pressed="(decisions[idx] ?? 'accepted') === 'accepted'"
            @click="setDecision(idx, 'accepted')"
          >
            Принять
          </button>
          <button
            type="button"
            data-action="reject"
            :aria-pressed="(decisions[idx] ?? 'accepted') === 'rejected'"
            @click="setDecision(idx, 'rejected')"
          >
            Отклонить
          </button>
        </div>
      </li>
    </ul>
    <p v-else>Нет предлагаемых правок.</p>

    <footer v-if="patches.length > 0" class="vaulter-html-diff-actions">
      <button type="button" data-action="accept-all" @click="acceptAll">
        Принять все
      </button>
      <button type="button" data-action="reject-all" @click="rejectAll">
        Отклонить все
      </button>
      <button
        type="button"
        class="vaulter-btn-primary"
        data-action="commit-patches"
        :disabled="Boolean(staleReason) || acceptedPatches.length === 0"
        @click="commitSelected"
      >
        Применить выбранные ({{ acceptedPatches.length }})
      </button>
    </footer>
  </section>
</template>
