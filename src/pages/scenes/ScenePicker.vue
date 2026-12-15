<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import Icon from '@/components/Icon.vue';

export interface PlaceOption { id: string; name: string; trail: string; search: string }
const props = defineProps<{ modelValue: string; options: PlaceOption[]; label: string }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const root = ref<HTMLElement>();
const list = ref<HTMLElement>();
const search = ref<HTMLInputElement>();
const open = ref(false);
const query = ref('');
const active = ref(0);
const top = ref(0);
const rowHeight = 44;
const selected = computed(() => props.options.find(o => o.id === props.modelValue));
const choices = computed(() => {
  const words = query.value.trim().toLowerCase().split(/[\s›>\/－-]+/).filter(Boolean);
  return words.length ? props.options.filter(o => words.every(w => o.search.includes(w))) : props.options;
});
// Render only the visible rows and a small scroll buffer even on large saves.
const first = computed(() => Math.max(0, Math.floor(top.value / rowHeight) - 3));
const visible = computed(() => choices.value.slice(first.value, first.value + 12));

function center(index: number) {
  active.value = Math.max(0, index);
  const el = list.value;
  if (!el) return;
  el.scrollTop = (active.value + 0.5) * rowHeight - el.clientHeight / 2;
  top.value = el.scrollTop;
}
function outside(e: Event) {
  if (!root.value || !e.composedPath().includes(root.value)) close();
}
function close() {
  open.value = false;
  document.removeEventListener('pointerdown', outside, true);
}
async function toggle() {
  if (open.value) return close();
  query.value = '';
  open.value = true;
  document.addEventListener('pointerdown', outside, true);
  await nextTick();
  center(choices.value.findIndex(o => o.id === props.modelValue));
  if (!window.matchMedia?.('(hover: none)').matches) search.value?.focus({ preventScroll: true });
  root.value?.scrollIntoView({ block: 'nearest' });
}
function choose(option?: PlaceOption) {
  if (!option) return;
  emit('update:modelValue', option.id);
  close();
}
function key(e: KeyboardEvent) {
  if (!open.value || e.isComposing) return;
  if (!['ArrowUp', 'ArrowDown', 'Escape', 'Enter'].includes(e.key)) return;
  e.stopPropagation();
  e.preventDefault();
  if (e.key === 'Escape') close();
  else if (e.key === 'Enter') choose(choices.value[active.value]);
  else center(Math.min(choices.value.length - 1, active.value + (e.key === 'ArrowDown' ? 1 : -1)));
}
watch(query, () => {
  if (open.value) center(query.value ? 0 : choices.value.findIndex(o => o.id === props.modelValue));
}, { flush: 'post' });
onBeforeUnmount(close);
</script>

<template>
  <div ref="root" class="place-select" @keydown="key">
    <button type="button" class="bbs-input picker-trigger" :aria-label="label" :aria-expanded="open" @click="toggle">
      <span>{{ selected?.name ?? '请选择地点' }}<small v-if="selected?.trail">{{ selected.trail }}</small></span>
      <Icon name="chevron" :size="12" />
    </button>
    <div v-if="open" class="picker-panel">
      <input ref="search" v-model="query" class="bbs-input" type="search" placeholder="搜索地点或上级路径" :aria-label="'搜索' + label" />
      <div ref="list" class="picker-list" role="listbox" :aria-label="label" @scroll.passive="top = list?.scrollTop ?? 0">
        <div v-if="!choices.length" class="no-result">未找到匹配地点</div>
        <div :style="{ height: choices.length * rowHeight + 'px' }">
          <div :style="{ transform: 'translateY(' + first * rowHeight + 'px)' }">
            <button v-for="(o,i) in visible" :key="o.id" type="button" role="option" :aria-selected="modelValue === o.id"
              :class="{ active: first + i === active }" :style="{ height: rowHeight + 'px' }" @click="choose(o)">
              <span>{{ o.name }}<small v-if="o.trail">{{ o.trail }}</small></span>
              <Icon v-if="modelValue === o.id" name="check" :size="14" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.place-select { min-width: 0; scroll-margin: 54px 0 8px; }
.picker-panel { padding: 5px; background: var(--bbs-surface); border: 1px solid var(--bbs-line); border-radius: var(--bbs-radius-sm); }
.picker-list { max-height: min(220px, 32dvh); overflow-y: auto; overscroll-behavior: contain; }
.picker-trigger, [role=option] { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 6px; cursor: pointer; text-align: left; }
[role=option] { padding: 2px 8px; font: inherit; font-size: 13px; color: var(--bbs-ink); background: transparent; border: none; }
[role=option]:hover, [role=option].active { background: var(--bbs-surface-2); }
[role=option][aria-selected=true] { color: var(--bbs-accent); background: var(--bbs-accent-soft); font-weight: 600; }
button span, small { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; min-width: 0; }
small, .no-result { color: var(--bbs-ink-muted); font-size: 11px; font-weight: 400; }
.no-result { padding: 10px; }
</style>
