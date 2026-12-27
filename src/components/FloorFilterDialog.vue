<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import ModalMask from './ModalMask.vue';
import { cancelFilter, confirmFilter, filterDialog as report, kinds, type Kind } from '@/memory/floor-filter';

const panel = ref<HTMLElement>();
const ids = ref(new Set<string>());
const search = ref(''), category = ref<Kind | ''>('');
const limit = ref(40);
const editing = computed(() => report.value?.stage === '待确认');
const pending = computed(() => editing.value || report.value?.stage === '筛选中');
const selected = computed(() => (report.value?.rows ?? []).filter(row => ids.value.has(row.id)));
const removed = computed(() => {
  const current = report.value;
  return current?.rows.filter(r => current.suggested.has(r.id) && !ids.value.has(r.id)).map(r => r.name) ?? [];
});
const groups = computed(() => kinds.map(kind => ({ kind, rows: selected.value.filter(row => row.kind === kind) })));
const candidates = computed(() => {
  const query = search.value.trim().toLowerCase();
  return (report.value?.rows ?? []).filter(r => (!category.value || r.kind === category.value)
    && (!query || (r.name + ' ' + r.hint + ' ' + (r.keywords ?? '')).toLowerCase().includes(query)));
});
const stats = computed(() => {
  const r = report.value;
  if (!r?.first) return [];
  return [r.first, ...r.second];
});
const inputTotal = computed(() => stats.value.reduce((n, s) => n + (s.usage?.input ?? s.estimate), 0));
const estimated = computed(() => stats.value.some(s => !s.usage));
const num = (n: number) => n.toLocaleString('zh-CN');
watch([search, category], () => { limit.value = 40; });
watch([report, () => report.value?.stage], async ([r]) => {
  if (!r) return;
  ids.value = new Set(r.selected);
  search.value = category.value = '';
  limit.value = 40;
  await nextTick();
  if (r === report.value) panel.value?.focus?.({ preventScroll: true });
}, { immediate: true });
function toggle(id: string) {
  if (ids.value.has(id)) ids.value.delete(id);
  else ids.value.add(id);
}
function close() {
  if (pending.value) cancelFilter();
  else report.value = null;
}
</script>

<template>
  <ModalMask :open="!!report" top-layer>
    <section v-if="report" ref="panel" tabindex="-1" class="mn-dialog bbs-floor-filter" role="dialog"
      aria-modal="true" aria-label="单楼资料筛选" @keydown.esc.stop.prevent="close" @keydown.stop>
      <header>
        <h3>#{{ report.floor }} · {{ editing ? '核对展开资料' : '两步筛选 · ' + report.stage }}</h3>
        <small>{{ report.trial ? '仅试跑 · 不写入' : '正式摘要 · 成功后写入' }} · 摘要 {{ report.summaryLabel }}</small>
      </header>
      <div class="mn-dialog-body">
        <p v-if="pending && report.first">筛选渠道 · {{ report.first.label }}</p>
        <p v-if="report.stage === '筛选中'" role="status">正在从 {{ report.rows.length }} 条资料中筛选…</p>
        <p v-if="report.error" class="failure">{{ report.error }}</p>
        <template v-if="editing || report.second.length || report.suggested.size">
          <div class="line">
            <strong>模型选中 {{ report.suggested.size }} · 当前 {{ ids.size }}</strong>
            <button v-if="editing" type="button" @click="ids = new Set(report.suggested)">恢复推荐</button>
          </div>
          <p v-if="editing">点名称可取消。未选条目只发索引，不能改写。可在下方搜索补选。</p>
          <div v-for="group in groups" :key="group.kind" class="group">
            <strong>{{ group.kind }} {{ group.rows.length }}</strong>
            <span v-if="!group.rows.length">无</span>
            <template v-for="r in group.rows" :key="r.id">
              <button v-if="editing" type="button" :title="r.hint" :aria-label="'取消选择' + r.name"
                :class="{ added: !report.suggested.has(r.id) }" @click="toggle(r.id)">{{ r.name }} ×</button>
              <span v-else>{{ r.name }}{{ report.suggested.has(r.id) ? '' : '（补选）' }}</span>
            </template>
          </div>
          <p v-if="!editing && removed.length">
            已取消 {{ removed.join('、') }}
          </p>
        </template>
        <div v-if="report.result" class="result"><strong>试跑返回</strong><pre>{{ report.result }}</pre></div>
        <details v-if="stats.length" :open="!editing">
          <summary>输入合计{{ estimated ? '约' : '' }} {{ num(inputTotal) }} tokens · 分步用量</summary>
          <p v-for="(s, i) in stats" :key="i">
            {{ !i ? '筛选' : i === 1 ? '摘要' : '摘要重试 ' + (i - 1) }} · {{ s.label }} · {{ (s.ms / 1000).toFixed(1) }} 秒<br>
            输入{{ s.usage ? ' ' + num(s.usage.input) : '估算 ' + num(s.estimate) }}
            {{ s.usage?.output != null ? ' · 输出 ' + num(s.usage.output) : '' }}
          </p>
          <p v-if="estimated">未返回用量时按消息 UTF-8 字节数 ÷ 3.35 估算。</p>
          <p v-if="report.second.length">含列出的重试。备用渠道切换按一次尝试显示，实际计费以渠道为准。</p>
        </details>
        <details v-if="report.raw"><summary>筛选原始返回</summary><pre>{{ report.raw }}</pre></details>
        <template v-if="editing">
          <input v-model="search" type="search" aria-label="搜索目录" placeholder="搜索名称、别名、关键词或路径" />
          <div class="group">
            <button type="button" :aria-pressed="!category" @click="category = ''">全部</button>
            <button v-for="k in kinds" :key="k" type="button" :aria-pressed="category === k" @click="category = k">{{ k }}</button>
            <small>{{ candidates.length }} 条</small>
          </div>
          <p v-if="!candidates.length">没有匹配的条目</p>
          <button v-for="r in candidates.slice(0, limit)" :key="r.id" type="button" class="entry"
            role="checkbox" :aria-checked="ids.has(r.id)" @click="toggle(r.id)">
            <span>{{ ids.has(r.id) ? '☑' : '☐' }} {{ r.name }}</span>
            <small>{{ r.kind }}{{ report.suggested.has(r.id) ? ids.has(r.id) ? ' · 推荐' : ' · 已取消' : ids.has(r.id) ? ' · 补选' : '' }}</small>
            <small v-if="r.hint" class="hint">{{ r.hint }}</small>
          </button>
          <button v-if="candidates.length > limit" type="button" @click="limit += 40">再显示 40 条</button>
        </template>
      </div>
      <footer class="line">
        <button type="button" @click="close">{{ pending ? '取消本次' : '关闭' }}</button>
        <button v-if="editing" type="button" class="mn-primary" @click="confirmFilter(report, ids)">
          {{ report.trial ? '确认试跑' : '确认并发送摘要' }}（{{ ids.size }}）
        </button>
      </footer>
    </section>
  </ModalMask>
</template>

<style scoped>
.bbs-floor-filter { overflow-wrap: anywhere; font-size: 14px; outline: none; }
.bbs-floor-filter :is(header,footer) { padding: 12px 16px; }
.bbs-floor-filter .mn-dialog-body { padding: 10px 16px; }
.bbs-floor-filter .line,.group { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.line { justify-content: space-between; }
.group { margin: 9px 0; }
.group strong { font-size: 12px; min-width: 44px; color: var(--bbs-ink-soft); }
.bbs-floor-filter :is(button,span) { max-width: 100%; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.bbs-floor-filter button { padding: 7px 10px; font-size: 13px; min-height: 34px; }
.bbs-floor-filter footer { border-top: 1px solid var(--bbs-line); }
.bbs-floor-filter footer button { min-height: 42px; }
.bbs-floor-filter .entry { width: 100%; display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; text-align: left; margin-bottom: 6px; gap: 0 6px; }
.entry .hint { grid-column: 1 / -1; }
.bbs-floor-filter :is(.added,[aria-pressed=true],[aria-checked=true]) { color: var(--bbs-accent); border-color: currentColor; font-weight: bold; }
.bbs-floor-filter summary { cursor: pointer; padding: 7px 0; font-size: 13px; color: var(--bbs-ink-soft); }
.bbs-floor-filter .failure { color: var(--bbs-danger); }
.bbs-floor-filter pre { font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 32dvh; overflow: auto; background: var(--bbs-surface-2); padding: 10px; border-radius: 10px; }
</style>
