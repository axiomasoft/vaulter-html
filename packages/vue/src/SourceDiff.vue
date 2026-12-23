<script setup lang="ts">
import type { BytePatch } from '@vaulter/html-source';

defineProps<{
  patches: BytePatch[];
  staleReason?: string | null;
  baseRevision?: string;
  bufferVersion?: number;
}>();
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
      <li v-for="(patch, idx) in patches" :key="idx" class="vaulter-html-diff-item">
        <span class="vaulter-html-diff-range">[{{ patch.from }}, {{ patch.to }})</span>
        <del class="vaulter-html-diff-old">{{ patch.expected }}</del>
        <ins class="vaulter-html-diff-new">{{ patch.text }}</ins>
      </li>
    </ul>
    <p v-else>Нет предлагаемых правок.</p>
  </section>
</template>
