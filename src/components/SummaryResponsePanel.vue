<script setup lang="ts">
import { computed, ref, watch, nextTick } from 'vue';
import { cancelFilter, filterDialog, lastFilter } from '@/memory/floor-filter';
import ModalMask from './ModalMask.vue';
import TableTextField from './TableTextField.vue';
import { eventJsonText } from '@/mnemosyne/event-response';
import { closeSummaryResponse, openSummaryResponse, summaryResponses, summaryResponseUi, summaryResponseError, type SummaryResponse, type SummaryAttempt } from '@/memory/summary-response';
import { recoverSummaryResponse, engineState } from '@/memory/engine';
import { hostScope, dailyState } from '@/mnemosyne/bridge';
import { derivedMeta } from '@/memory/store';
defineProps<{ historyOnly?: boolean; dialogOnly?: boolean }>();
const scope = computed(() => { void dailyState.generation; void derivedMeta.rev; return hostScope(); });
const records = computed(() => summaryResponses.filter(r => r.scope === scope.value));
const selected = computed({
  get: () => {
    const record = records.value.find(r => r.id === summaryResponseUi.selectedId);
    const attempt = record?.attempts[summaryResponseUi.attempt];
    return record && attempt ? { record, attempt } : null;
  },
  set: (value: { record: SummaryResponse; attempt: SummaryAttempt } | null) => {
    if (value) openSummaryResponse(value.record, value.record.attempts.indexOf(value.attempt));
    else closeSummaryResponse(scope.value);
  },
});
const saving = ref(false), saveError = ref('');
const panel = ref<HTMLElement | null>(null);
watch(() => selected.value?.attempt, async attempt => { saveError.value = ''; if (attempt) { await nextTick(); panel.value?.focus?.({ preventScroll: true }); } });
function trapFocus(event: KeyboardEvent) {
  const targets = [...(panel.value?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), summary') ?? [])]
    .filter(el => el.getClientRects().length);
  if (!targets.length) return;
  const index = targets.findIndex(el => event.composedPath().includes(el));
  if (index < 0 || (!event.shiftKey && index === targets.length - 1) || (event.shiftKey && index === 0)) {
    event.preventDefault(); targets[event.shiftKey ? targets.length - 1 : 0]?.focus();
  }
}
const originalDraft = computed(() => eventJsonText(selected.value?.attempt.raw ?? ''));
const draft = computed({
  get: () => selected.value?.attempt.draft ?? originalDraft.value,
  set: text => { if (selected.value) selected.value.attempt.draft = text; },
});
const draftEmpty = computed(() => !draft.value.trim());
const error = computed(() => {
  if (!selected.value || selected.value.attempt.raw === null) return '';
  return draftEmpty.value ? '待应用 JSON 为空' : summaryResponseError(selected.value.record, draft.value);
});
watch(scope, () => { summaryResponseUi.selectedId = 0; saveError.value = ''; });
function open(record: SummaryResponse, attempt: SummaryAttempt) {
  if (saving.value) return;
  selected.value = { record, attempt }; saveError.value = '';
}
async function confirm() {
  const target = selected.value;
  if (!target || target.attempt.raw === null || saving.value || engineState.running || target.record.applied || error.value) return;
  saving.value = true; saveError.value = '';
  try {
    await recoverSummaryResponse(target.record, draft.value);
    if (selected.value?.record.id === target.record.id) selected.value = null;
  } catch (e) { saveError.value = (e as Error).message; }
  finally { saving.value = false; }
}
const labels = { api: 'API 请求失败（未取得正文）', empty: '返回为空', parse: '解析失败', validation: '校验或写入失败', ready: '待确认，尚未写入', ok: '已应用' };
</script>
<template>
  <template v-if="!dialogOnly && lastFilter && lastFilter.scope === scope">
    <button v-if="lastFilter.stage === '筛选中' && lastFilter.first" type="button" class="bbs-btn bbs-btn-sm"
      @click="cancelFilter(lastFilter)">#{{ lastFilter.floor }} 后台筛选中 · 取消本次</button>
    <button v-else-if="['完成','失败','已取消'].includes(lastFilter.stage)" type="button" class="bbs-btn bbs-btn-sm"
      @click="filterDialog = lastFilter">上次两步筛选 · #{{ lastFilter.floor }} · {{ lastFilter.stage }} · 查看用量</button>
  </template>
  <details v-if="!dialogOnly && records.length" class="bbs-response-history">
    <summary>摘要返回记录（{{ records.length }} 次请求）</summary>
    <p>仅本次插件会话保留最多 20 次请求的每次尝试，优先保留未应用返回；关闭窗口不会丢失，刷新页面会清空。可在设置中开启“成功后预览编辑”（默认关闭），仅预览 L1 及以上总结；单楼摘要成功后直接保存，失败返回始终可复用。</p>
    <article v-for="record in records" :key="record.id">
      <strong>{{ record.title }}</strong>
      <span v-if="record.running"> · 处理中</span>
      <span v-else-if="record.applied"> · 已应用，返回只读</span>
      <div v-for="(attempt, index) in record.attempts" :key="index">
        <button @click="open(record, attempt)">第 {{ index + 1 }} 次 · {{ record.applied && attempt.kind === 'ready' ? '已确认应用' : labels[attempt.kind] }} · 查看{{ !record.applied && attempt.raw !== null ? ' / 编辑复用' : '' }}</button>
      </div>
    </article>
  </details>
  <ModalMask v-if="!historyOnly" :open="!!selected" top-layer>
    <form v-if="selected" ref="panel" tabindex="-1" @keydown.tab="trapFocus" class="mn-dialog bbs-summary-response" role="dialog" aria-modal="true" aria-label="审阅摘要返回"
      @submit.prevent="confirm" @keydown.esc.stop.prevent="!saving && (selected = null)">
      <header><h3>审阅摘要返回</h3><small>{{ selected.record.title }}</small></header>
      <div class="mn-dialog-body">
        <p v-if="selected.record.applied">本次请求已经应用。这里保留各次返回供诊断，不会重复覆盖摘要。</p>
        <p v-else-if="selected.record.autoLevel">可编辑下方总结。确认后保存这一层，再检查下一层是否达到总结阈值。</p>
        <p v-else>可修改返回 JSON，确认后使用同一次请求的来源重新校验并写入，不再调用 API。来源或目标已改变时会拒绝旧结果。</p>
        <p v-if="selected.attempt.error" class="bbs-error">原始失败：{{ selected.attempt.error }}</p>
        <p v-if="selected.attempt.raw === null">API 请求未提供正文，无法复用返回。请检查 API 错误后重新生成。</p>
        <template v-else>
          <label>待应用 JSON<TableTextField v-model="draft" label="待应用摘要 JSON" :disabled="saving || selected.record.running || selected.record.applied" /></label>
          <p v-if="!selected.record.applied" role="status">{{ error || '格式通过；确认时还会校验来源和表格版本' }}</p>
          <button v-if="!selected.record.applied && draftEmpty && originalDraft" type="button"
            :disabled="saving || selected.record.running" @click="draft = originalDraft">恢复 AI 原文</button>
          <details><summary>AI 返回正文（原样 · {{ selected.attempt.raw.length }} 字符）</summary>
            <p>仅接口提供的输出正文，不含独立思考内容、请求密钥或网络响应头。</p>
            <pre>{{ selected.attempt.raw || '（返回正文为空）' }}</pre>
          </details>
        </template>
        <p v-if="saveError" class="bbs-error" role="alert">{{ saveError }}</p>
      </div>
      <footer>
        <button type="button" :disabled="saving" @click="selected = null">关闭（不保存，保留草稿）</button>
        <button v-if="!selected.record.applied && selected.attempt.raw !== null" class="mn-primary"
          :disabled="saving || engineState.running || selected.record.running || !!error">{{ saving ? '正在应用…' : selected.record.autoLevel ? '确认并保存' : '确认应用（不调用 API）' }}</button>
      </footer>
    </form>
  </ModalMask>
</template>
<style scoped>
.bbs-response-history { margin: 14px 0; padding: 12px; border: 1px solid var(--bbs-line); border-radius: 10px; }
.bbs-response-history article { margin-top: 12px; }
.bbs-response-history p { font-size: 12px; }
.bbs-summary-response { width: min(680px, calc(100vw - 28px)); }
.bbs-summary-response :deep(textarea) { min-height: 240px; font-family: var(--bbs-font-mono); }
.bbs-summary-response pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 280px; overflow: auto; }
.bbs-summary-response details { margin: 12px 0; }
</style>
