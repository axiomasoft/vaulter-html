<script setup lang="ts">
import { computed } from 'vue';
import { UNAVAILABLE_LINK_MESSAGE } from '@vaulter/markdown-source';

export interface BacklinkItem {
  sourceDocumentId: string;
  sourceTitle: string;
  fragment?: string | null;
  alias?: string | null;
  accessible: boolean;
}

const props = defineProps<{
  items: BacklinkItem[];
  targetAccessible: boolean;
}>();

const emit = defineEmits<{
  (e: 'open', payload: { sourceDocumentId: string; fragment?: string | null }): void;
}>();

/**
 * Only accessible backlinks are counted and rendered.
 * Hidden or revoked items never reveal their title, tag, or count.
 */
const visibleItems = computed(() => {
  if (!props.targetAccessible) {
    return [];
  }
  return props.items.filter((item) => item.accessible);
});

function handleOpen(item: BacklinkItem): void {
  if (!item.accessible || !props.targetAccessible) {
    return;
  }
  emit('open', {
    sourceDocumentId: item.sourceDocumentId,
    fragment: item.fragment ?? null,
  });
}
</script>

<template>
  <section class="vaulter-backlinks" data-component="vaulter-backlinks">
    <header class="vaulter-backlinks-header">
      Обратные ссылки ({{ visibleItems.length }})
    </header>

    <p v-if="!targetAccessible || visibleItems.length === 0" class="vaulter-backlinks-empty">
      {{ UNAVAILABLE_LINK_MESSAGE }}
    </p>

    <ul v-else class="vaulter-backlinks-list">
      <li v-for="item in visibleItems" :key="`${item.sourceDocumentId}:${item.fragment ?? ''}`">
        <button type="button" @click="handleOpen(item)">
          {{ item.alias || item.sourceTitle }}
          <span v-if="item.fragment">#{{ item.fragment }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>
