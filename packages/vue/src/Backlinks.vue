<script setup lang="ts">
import { computed, ref } from 'vue';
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
  total?: number;
  pageSize?: number;
  offset?: number;
  nextCursor?: string | null;
  loading?: boolean;
}>();

const emit = defineEmits<{
  (e: 'open', payload: { sourceDocumentId: string; fragment?: string | null }): void;
  (e: 'paginate', payload: { direction: 'prev' | 'next'; offset: number; cursor: string | null }): void;
}>();

const filterQuery = ref('');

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

const filteredItems = computed(() => {
  const q = filterQuery.value.trim().toLowerCase();
  if (q.length === 0) {
    return visibleItems.value;
  }
  return visibleItems.value.filter(
    (item) =>
      item.sourceTitle.toLowerCase().includes(q) ||
      (item.alias ?? '').toLowerCase().includes(q) ||
      (item.fragment ?? '').toLowerCase().includes(q),
  );
});

const effectiveTotal = computed(() => {
  if (!props.targetAccessible) {
    return 0;
  }
  return props.total !== undefined ? Math.max(visibleItems.value.length, props.total) : visibleItems.value.length;
});

const currentOffset = computed(() => Math.max(0, props.offset ?? 0));
const currentLimit = computed(() => Math.max(1, props.pageSize ?? 50));
const canPrev = computed(() => props.targetAccessible && currentOffset.value > 0 && !props.loading);
const canNext = computed(
  () =>
    props.targetAccessible &&
    !props.loading &&
    (Boolean(props.nextCursor) || currentOffset.value + visibleItems.value.length < effectiveTotal.value),
);

function handleOpen(item: BacklinkItem): void {
  if (!item.accessible || !props.targetAccessible) {
    return;
  }
  emit('open', {
    sourceDocumentId: item.sourceDocumentId,
    fragment: item.fragment ?? null,
  });
}

function goPrev(): void {
  if (!canPrev.value) return;
  emit('paginate', {
    direction: 'prev',
    offset: Math.max(0, currentOffset.value - currentLimit.value),
    cursor: null,
  });
}

function goNext(): void {
  if (!canNext.value) return;
  emit('paginate', {
    direction: 'next',
    offset: currentOffset.value + currentLimit.value,
    cursor: props.nextCursor ?? null,
  });
}
</script>

<template>
  <section class="vaulter-backlinks" data-component="vaulter-backlinks">
    <header class="vaulter-backlinks-header">
      <span>Обратные ссылки ({{ effectiveTotal }})</span>
      <input
        v-if="targetAccessible && visibleItems.length > 0"
        v-model="filterQuery"
        type="search"
        class="vaulter-backlinks-filter"
        placeholder="Фильтр..."
        aria-label="Фильтр обратных ссылок"
      />
    </header>

    <p v-if="!targetAccessible || visibleItems.length === 0" class="vaulter-backlinks-empty">
      {{ UNAVAILABLE_LINK_MESSAGE }}
    </p>

    <ul v-else class="vaulter-backlinks-list">
      <li v-for="item in filteredItems" :key="`${item.sourceDocumentId}:${item.fragment ?? ''}`">
        <button type="button" @click="handleOpen(item)">
          {{ item.alias || item.sourceTitle }}
          <span v-if="item.fragment">#{{ item.fragment }}</span>
        </button>
      </li>
    </ul>

    <footer v-if="canPrev || canNext" class="vaulter-backlinks-pagination">
      <button type="button" data-action="prev-page" :disabled="!canPrev" @click="goPrev">
        Назад
      </button>
      <button type="button" data-action="next-page" :disabled="!canNext" @click="goNext">
        Далее
      </button>
    </footer>
  </section>
</template>
