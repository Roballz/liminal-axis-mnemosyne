<script setup lang="ts">
import UnarchivedSummaryAction from '@/components/UnarchivedSummaryAction.vue';
import ReplyBlockerPanel from "@/components/ReplyBlockerPanel.vue";
import { generationPauses, clearGenerationPauses, exportGenerationPauses } from '@/memory/generation-diagnostics';
import SummaryReviewPanel from "@/components/SummaryReviewPanel.vue";
import CoreBackupPanel from '@/components/CoreBackupPanel.vue';
import CoreLibraryPanel from '@/components/CoreLibraryPanel.vue';
import { shallowRef, ref, watch, computed, onBeforeUnmount } from 'vue';
import BbsSelect from '@/components/BbsSelect.vue';
import {
  dailyState,
  unarchivedSummaries,
  dailyReplyBlocker,
  dailyBranchChoices,
  syncDaily,
  chooseNewStory,
  confirmFork,
  invalidateDaily,
  readDailyReview,
  dailyCurrent,
  hostScope,
  hostVersion,
  hiddenRoleRepairRefs,
  previewArchiveReconnect,
  reconnectArchive,
  deleteDailyArchive,
  serializeDailyActivation,
} from '@/mnemosyne/bridge';
import { archiveDeletionChoices, previewArchiveDeletion, type ArchiveDeletionPlan } from '@/mnemosyne/archive-deletion';
import { activeLibrary, ACTIVE_KEY } from '@/mnemosyne/db';
import { keepSummary } from '@/mnemosyne/canonical';
import { reviewDifference, type ReviewDifference } from '@/mnemosyne/review-diagnostics';
import { previewRoleRepairs, confirmRoleRepairs, type RoleRepairCandidate } from '@/mnemosyne/source-role-repair';
import { exportCoreLibrary, prepareCoreBackup, restoreCorePackage, restoreCoreArchive, readCorePackageSize, reorganizeCore, cleanCoreHistory } from '@/mnemosyne/core-backup-runtime';
import { BACKUP_MAX_BYTES, BACKUP_MAX_MIB, corePackageSizeError } from '@/mnemosyne/core-backups';
import type { CorePackageSize } from '@/mnemosyne/core-package-size';
import { regenerateFloor, regenerateHigherSummary } from '@/memory/engine';
import { copyLegacyKnowledge } from '@/memory/vector/knowledge';
import { currentVectorDb } from '@/memory/vector/scope';
import { check, type CapturedView } from '@/mnemosyne/model';
const prefix = ref(0),
  branch = ref(''),
  error = ref(''),
  notice = ref(''),
  busy = ref(false);
const choices = shallowRef<Awaited<ReturnType<typeof dailyBranchChoices>>>([]);
const packageSize = shallowRef<CorePackageSize>();
const reorganizeProgress = ref('');
const sizeLabels: Record<string, string> = {
  memory_payloads: '共享摘要、事件内容与引用块',
  stories: '故事', branches: '分支', source_messages: '消息身份', source_revisions: '正文版本与旧版全文',
  source_bodies: '当前保留正文', history_snapshots: '正文历史索引', manifest_blocks: '正文引用块',
  host_bindings: '聊天绑定', message_mappings: '消息映射', memories: '摘要身份', memory_revisions: '摘要内容与依赖',
  memory_views: '摘要历史视图', memory_selection_nodes: '摘要索引节点', reviews: '审核与来源凭据',
  event_chains: '事件', event_revisions: '事件版本', event_memberships: '事件关联', event_progress: '事件进展',
  event_processing_receipts: '事件处理记录', custom_table_defs: '自定义表定义', custom_table_rows: '自定义表内容',
  table_receipts: '填表记录', table_history: '表格历史', library_meta: '库设置与维护记录',
};
const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);
watch(() => [dailyState.scope, dailyState.generation], () => { packageSize.value = undefined; });
const loadingChoices = ref(false);
const reconnectChoices = shallowRef<Awaited<ReturnType<typeof dailyBranchChoices>>>([]);
const reconnectChoice = ref('');
const reconnectPreview = shallowRef<Awaited<ReturnType<typeof previewArchiveReconnect>> | null>(null);
const reconnectOptions = computed(() => [{ value: '', label: '请选择改名前的原档案' }, ...reconnectChoices.value]);
watch(reconnectChoice, () => { reconnectPreview.value = null; });
const selected = computed(() => choices.value.find(c => c.value === branch.value));
const choiceOptions = computed(() => [{ value: '', label: '请选择来源聊天' }, ...choices.value]);
const currentChatName = computed(() => {
  try { return JSON.parse(dailyState.scope)[1] || '未打开聊天'; } catch { return '未打开聊天'; }
});
let choiceRun = 0;
watch(() => [dailyState.conflict, dailyState.scope, dailyState.generation], async (_, __, cleanup) => {
  const runId = ++choiceRun;
  let active = true;
  cleanup(() => { active = false; });
  choices.value = [];
  branch.value = '';
  loadingChoices.value = dailyState.conflict;
  if (!dailyState.conflict) return;
  try {
    const result = await dailyBranchChoices();
    if (!active || runId !== choiceRun) return;
    choices.value = result;
    branch.value = result.find(c => c.inherited)?.value ?? '';
  } catch (e) {
    if (active && runId === choiceRun) error.value = String((e as Error).message);
  } finally {
    if (active && runId === choiceRun) loadingChoices.value = false;
  }
}, { immediate: true });
watch(branch, () => { prefix.value = selected.value?.suggested ?? 0; });
const reviewView = shallowRef<CapturedView | null>(null),
  reviewStates = shallowRef(new Map<string, string>());
const reviewPage = ref(0);
const unarchivedPage = ref(0);
const unarchivedRows = computed(() => [...unarchivedSummaries.value.values()].reverse());
watch(unarchivedSummaries, () => { unarchivedPage.value = 0; });
const pendingMemories = computed(() => reviewView.value?.memories.filter(m => ['needs_review', 'needs_rebuild'].includes(reviewStates.value.get(m.id)!)) ?? []);
const difference = shallowRef<{ id: string; value: ReviewDifference } | null>(null);
const roleRepair = shallowRef<{ candidates: RoleRepairCandidate[]; eligibility: string } | null>(null);
const roleNames = { user: '用户', assistant: 'AI', system: '系统' };
let reviewRun = 0, disposed = false;
let reviewStamp: { host: string; generation: number; scope: string; library: Awaited<ReturnType<typeof activeLibrary>> } | null = null;
function clearReviews() {
  reviewRun++;
  reviewView.value = null;
  reviewStates.value = new Map();
  reviewStamp = null;
  difference.value = null;
  roleRepair.value = null;
  reviewPage.value = 0;
}
watch(() => dailyState.scope, () => { clearReviews(); reconnectChoices.value = []; reconnectChoice.value = ''; reconnectPreview.value = null; error.value = ''; notice.value = ''; }, { flush: 'sync' });
onBeforeUnmount(() => { disposed = true; clearReviews(); });
async function run(fn: () => Promise<unknown>) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await fn();
  } catch (e) {
    error.value = String((e as Error).message);
  } finally {
    busy.value = false;
  }
}
async function refresh() {
  await syncDaily();
  notice.value = '当前聊天归档已完成。查看摘要请使用原生「摘要」页。';
}
async function loadReconnectChoices() {
  reconnectPreview.value = null;
  const result = await dailyBranchChoices(true);
  if (disposed) return;
  reconnectChoices.value = result;
  reconnectChoice.value = result.find(c => c.inherited)?.value ?? '';
}
async function inspectReconnect() {
  const choice = reconnectChoice.value;
  reconnectPreview.value = null;
  const value = await previewArchiveReconnect(choice);
  check(!disposed && choice === reconnectChoice.value, '选择已改变，请重新预览');
  reconnectPreview.value = value;
}
async function applyReconnect() {
  const preview = reconnectPreview.value;
  check(preview, '请先预览原档案');
  if (!confirm('请确认这是同一聊天改名后的原档案，不是要继续独立发展的新分支。接回会恢复使用原分支；当前误建档案完整保留为未连接，不合并、不删除两边记录。继续？')) return;
  await reconnectArchive(preview, () => !disposed && reconnectPreview.value === preview);
  reconnectPreview.value = null;
  reconnectChoices.value = [];
  reconnectChoice.value = '';
  clearReviews();
  notice.value = `已接回原档案。库内原有 ${preview.plan.events} 条事件链；仍有 ${dailyState.review} 条摘要待审核。若事件未显示，请继续检查隐藏来源差异。`;
}
const deletionChoices = ref<{ value: string; label: string }[]>([]);
const deletionChoice = ref('');
const deletionPreview = shallowRef<{ lib: Awaited<ReturnType<typeof activeLibrary>>; plan: ArchiveDeletionPlan } | null>(null);
watch(deletionChoice, () => { deletionPreview.value = null; });
watch(() => dailyState.scope, () => { deletionPreview.value = null; });
async function loadDeletionChoices() {
  deletionPreview.value = null;
  deletionChoices.value = await archiveDeletionChoices(await activeLibrary());
  deletionChoice.value = '';
}
async function inspectDeletion() {
  deletionPreview.value = null;
  const choice = deletionChoice.value, scope = hostScope();
  const lib = await activeLibrary(), plan = await previewArchiveDeletion(lib, choice);
  check(!disposed && choice === deletionChoice.value && scope === hostScope(), '选择或聊天已改变，请重新预览');
  deletionPreview.value = { lib, plan };
}
async function applyDeletion() {
  const preview = deletionPreview.value;
  check(preview, '请先预览删除范围');
  if (!confirm(`永久删除这个聊天档案？\n${preview.plan.labels.join('\n')}\n包括其正文、摘要、事件链和自定义表。不会删除宿主聊天，也不会删除其他聊天档案。删除不能逐项撤销。不会为本次删除另存保护包，只能从此前已有的备份恢复；最近一次备份之后新增的数据可能无法找回。恢复备份会恢复整个核心库，而非只撤销此档案。`)) return;
  await deleteDailyArchive(preview.lib, preview.plan, () => !disposed && deletionPreview.value === preview);
  clearReviews();
  reconnectChoices.value = []; reconnectPreview.value = null;
  await loadDeletionChoices();
  notice.value = '已删除所选聊天档案。该聊天的自动建档已暂停；其他档案保持不变。';
}
async function loadReviews() {
  clearReviews();
  const ticket = reviewRun;
  check(!dailyState.pending && !dailyState.conflict, '请等当前聊天归档完成后再读取；本按钮不会触发归档');
  // Reuse the same exactly checked projection as the top review panel. Opening
  // diagnostics must not clone every source body a second time after archival.
  const result = await readDailyReview();
  check(result, '当前聊天尚未绑定已有档案');
  if (disposed || ticket !== reviewRun) return;
  const { view, validity: states, host, generation, lib: library } = result;
  const stamp = { host, generation, scope: hostScope(), library };
  check(host === hostVersion() && generation === dailyState.generation, '聊天已改变，请重新加载待审核项');
  reviewView.value = view;
  reviewStates.value = states;
  reviewStamp = stamp;
  reviewPage.value = 0;
}
async function checkedReview() {
  const view = reviewView.value, stamp = reviewStamp;
  check(view && stamp, '请先加载待审核项');
  const valid = await dailyCurrent(view, stamp.host, stamp.generation) && stamp.library === await activeLibrary();
  const guard = () => !disposed && reviewView.value === view && reviewStamp === stamp && stamp.scope === hostScope() && stamp.host === hostVersion() && stamp.generation === dailyState.generation;
  check(valid && guard(), '聊天或档案已改变，请重新加载待审核项');
  return { view, stamp, guard };
}
async function inspectReview(id: string) {
  const { view, stamp, guard } = await checkedReview();
  const value = await reviewDifference(stamp.library, view, id);
  const valid = await dailyCurrent(view, stamp.host, stamp.generation) && stamp.library === await activeLibrary();
  check(valid && guard(), '聊天或档案已改变，请重新加载待审核项');
  difference.value = { id, value };
}
async function previewHiddenRoles() {
  const { view, stamp, guard } = await checkedReview();
  roleRepair.value = null;
  const eligible = hiddenRoleRepairRefs(view), eligibility = JSON.stringify(eligible);
  const candidates = await previewRoleRepairs(stamp.library, view, eligible);
  check(await dailyCurrent(view, stamp.host, stamp.generation) && guard() && eligibility === JSON.stringify(hiddenRoleRepairRefs(view)), '聊天或隐藏状态已改变，请重新预览');
  roleRepair.value = { candidates, eligibility };
}
async function repairHiddenRoles() {
  const { view, stamp, guard } = await checkedReview(), preview = roleRepair.value;
  check(preview?.candidates.length, '请先预览隐藏来源修复');
  const repairGuard = () => guard() && roleRepair.value === preview && preview.eligibility === JSON.stringify(hiddenRoleRepairRefs(view));
  check(repairGuard(), '隐藏状态已改变，请重新预览');
  if (!confirm('请确认列出的楼层原本都是普通 AI 回复，只因隐藏被旧版记为系统。确认后仅在当前分支认可列出的来源版本；正文、摘要和事件记录保留原样。继续？')) return;
  await confirmRoleRepairs(stamp.library, view, preview.candidates, repairGuard);
  await syncDaily();
  await loadReviews();
  notice.value = `已记录隐藏来源修复；当前仍有 ${dailyState.review} 条待审核。请到事件页查看恢复结果。`;
}
async function review(id: string, action: 'keep' | 'rebuild') {
  const { view, stamp, guard } = await checkedReview();
  const memory = view.memories.find((m) => m.id === id)!;
  if (action === 'keep') await keepSummary(stamp.library, view, id, guard);
  else if (memory.level) await regenerateHigherSummary(memory.hostId);
  else {
    const floor = view.refs.findIndex((r) => r.message === memory.anchor);
    if (floor >= 0) await regenerateFloor(floor);
  }
  await syncDaily();
  await loadReviews();
}
async function download(single = false) {
  const archive = single ? dailyState.branch : undefined;
  check(!single || archive && !dailyState.pending, '请等待当前聊天归档完成');
  const lib = await activeLibrary(), preparingSelector = localStorage.getItem(ACTIVE_KEY);
  await prepareCoreBackup(lib, () => !disposed && preparingSelector === localStorage.getItem(ACTIVE_KEY) && (!single || archive === dailyState.branch));
  const selector = localStorage.getItem(ACTIVE_KEY), generation = dailyState.generation;
  const result = await exportCoreLibrary(lib,
    () => !disposed && selector === localStorage.getItem(ACTIVE_KEY) && generation === dailyState.generation && (!single || archive === dailyState.branch), archive || undefined);
  const url = URL.createObjectURL(result.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = single ? `mnemosyne-archive-${archive}.json` : `mnemosyne-daily-v${result.version}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notice.value = `${single ? '当前单档案' : '整库'}核心包已生成（${(result.blob.size / 1024 / 1024).toFixed(2)} MiB），请确认浏览器已保存下载文件。`;
  if (result.blob.size > BACKUP_MAX_BYTES)
    error.value = `${corePackageSizeError(result.blob.size)}；已生成导出副本，但本版本暂不能直接导入此文件。`;
}
async function inspectPackageSize() {
  packageSize.value = undefined;
  const lib = await activeLibrary(), selector = localStorage.getItem(ACTIVE_KEY);
  const stamp = `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`;
  packageSize.value = await readCorePackageSize(lib, () => !disposed && selector === localStorage.getItem(ACTIVE_KEY) &&
    stamp === `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`);
}
async function reorganize() {
  const lib = await activeLibrary(), selector = localStorage.getItem(ACTIVE_KEY);
  const stamp = `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`;
  const valid = () => !disposed && selector === localStorage.getItem(ACTIVE_KEY) &&
    stamp === `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`;
  reorganizeProgress.value = '正在准备独立新库…';
  try {
    const result = await serializeDailyActivation(() => reorganizeCore(lib, valid, value => {
      const labels = { copy: '正在复制', views: '正在重建历史索引', verify: '正在逐条核对', validate: '正在完整校验' };
      reorganizeProgress.value = `${labels[value.phase]}${value.store ? ' · ' + (sizeLabels[value.store] || value.store) : ''} · ${value.records} 条`;
    }));
    packageSize.value = undefined;
    invalidateDaily();
    await refresh();
    notice.value = `已无损整理并切换到新库：整理前 ${mib(result.beforeBytes)} MiB，整理后 ${mib(result.afterBytes)} MiB。原库保留，今后写入继续共享存储。请导出新的核心包保存。`;
  } finally { reorganizeProgress.value = ''; }
}
async function cleanHistory() {
  if (!confirm('永久清理当前库各档案中已替换且无引用的旧正文、旧摘要、过期回执和无用索引，并彻底移除旧版已删除的表。与固定快照逐项一致的手改摘要来源列表会无损压缩。保留事件关联、概要、进展及其必要来源，待审核内容仍需审核；保留其他分支仍在使用的来源依赖。无法再查看被清理的历史版本，建议先保留一份整库核心包。继续？')) return;
  const lib = await activeLibrary(), selector = localStorage.getItem(ACTIVE_KEY);
  await prepareCoreBackup(lib, () => !disposed && selector === localStorage.getItem(ACTIVE_KEY));
  const stamp = `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`;
  const valid = () => !disposed && selector === localStorage.getItem(ACTIVE_KEY) &&
    stamp === `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`;
  reorganizeProgress.value = '正在后台计算历史清理范围…';
  try {
    const result = await serializeDailyActivation(() => cleanCoreHistory(lib, valid, value => {
      reorganizeProgress.value = value.phase === 'validate' ? '正在校验清理后的完整引用…'
        : `正在整理第 ${value.records} 个档案…`;
    }));
    packageSize.value = undefined;
    invalidateDaily(); await refresh();
    notice.value = `历史清理完成：数据记录从 ${mib(result.beforeBytes)} MiB 减至 ${mib(result.afterBytes)} MiB；移除 ${result.removed.memory_revisions} 个旧摘要版本、${result.removed.memory_views} 份旧视图、${result.removed.history_snapshots} 份旧正文索引，另压缩 ${result.compactedPrefixes} 条摘要的重复来源编号。请重新导出核心包；以前下载的文件不会自动缩小。`;
  } finally { reorganizeProgress.value = ''; }
}
async function copyPackageSize() {
  check(packageSize.value, '请先分析核心包体积');
  await navigator.clipboard.writeText(JSON.stringify(packageSize.value, null, 2));
  notice.value = '已复制体积统计，仅含记录数量和大小，不含聊天正文、摘要内容或档案名称。';
}
async function restore(event: Event) {
  const input = event.target as HTMLInputElement,
    file = input.files?.[0];
  input.value = '';
  if (!file || !confirm('恢复会写入新的空库，校验成功后切换；原库保留。继续？')) return;
  const selector = localStorage.getItem(ACTIVE_KEY);
  const revision = () => `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`;
  const stamp = revision(), archiveError = dailyState.error;
  const valid = () => !disposed && selector === localStorage.getItem(ACTIVE_KEY) && stamp === revision() &&
    (!dailyState.pending || !!archiveError && dailyState.error === archiveError);
  await serializeDailyActivation(() => restoreCorePackage(file, valid));
  invalidateDaily();
  try { await refresh(); }
  catch (e) {
    if (!dailyState.conflict) throw e;
    notice.value = '核心包已验证并恢复到新库，原库仍保留。当前聊天名称或绑定与备份不同，请在“聊天改名 / 接回已有档案”中选择原档案。';
    return;
  }
  notice.value = '已验证并切换到恢复的新库，原库仍保留。';
}
async function restoreSingle(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0]; input.value = '';
  if (!file || !confirm('仅恢复这份单档案包对应的聊天档案，其他档案和全库设置保留。文件必须属于当前聊天档案。随后按宿主聊天同步当前正文；如需恢复宿主正文，请另外恢复宿主聊天文件。继续？')) return;
  const lib = await activeLibrary(), selector = localStorage.getItem(ACTIVE_KEY), archive = dailyState.branch, scope = dailyState.scope;
  const stamp = `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}`, archiveError = dailyState.error;
  const valid = () => !disposed && selector === localStorage.getItem(ACTIVE_KEY) && archive === dailyState.branch && scope === dailyState.scope &&
    stamp === `${dailyState.generation}:${dailyState.revision}:${dailyState.tableRevision}` && (!dailyState.pending || !!archiveError && archiveError === dailyState.error);
  const result = await serializeDailyActivation(() => restoreCoreArchive(lib, file, valid, { branch: archive || undefined, scope: scope || undefined }));
  invalidateDaily(); await refresh();
  packageSize.value = undefined;
  notice.value = `已恢复单档案“${result.label}”，其他档案及全库设置保留。`;
}
async function copyKnowledge() {
  const db = currentVectorDb();
  if (!db) throw new Error('请打开角色聊天');
  const n = await copyLegacyKnowledge(db);
  notice.value = `已复制 ${n} 个知识库文件及可复用向量，旧库未改动。请到知识库页检查。`;
}
</script>
<template>
  <section class="mn-page">
    <SummaryReviewPanel :disabled="busy" />
    <h2>Mnemosyne 档案 / 迁移</h2>
    <p class="mn-muted">查看归档状态，备份或恢复本机资料。日常阅读和编辑摘要，请用原生摘要页。</p>
    <div class="mn-card mn-status" role="status">
      <strong>{{ dailyState.status }}</strong>
      <p>正文 {{ dailyState.archived }} · 摘要 {{ dailyState.summaries }} · 待审核 {{ dailyState.review }}</p>
      <details v-if="unarchivedSummaries.size">
        <summary>待重新归档 · {{ unarchivedSummaries.size }} 条楼层摘要</summary>
        <p>这些楼层在聊天中保留了摘要文字，当前档案缺少对应版本。核对后可直接归档。</p>
        <p v-for="item in unarchivedRows.slice(unarchivedPage * 10, unarchivedPage * 10 + 10)" :key="item.hostId">
          #{{ item.floor }} · {{ item.text.slice(0, 48) }} <UnarchivedSummaryAction :item="item" :disabled="busy" />
        </p>
        <div v-if="unarchivedRows.length > 10" class="mn-actions">
          <button :disabled="!unarchivedPage" @click="unarchivedPage--">上一页</button>
          <button :disabled="(unarchivedPage + 1) * 10 >= unarchivedRows.length" @click="unarchivedPage++">下一页</button>
        </div>
      </details>
      <details>
        <summary>当前聊天与档案标识（只读）</summary>
        <p>当前聊天：{{ currentChatName }}</p>
        <p style="overflow-wrap: anywhere">分支档案：{{ dailyState.branch || '尚未确认当前聊天的档案' }}</p>
        <small>可切换聊天比较此标识；“已归档”表示当前聊天已保存，不表示它继承了另一聊天。没有旧绑定的聊天会自动建立独立档案。</small>
      </details>
      <small
        >归档完成后，可在这里查看已入库的正文和摘要数量，以及仍需处理的楼层。</small
      >
    </div>
    <p v-if="dailyState.error || error" class="mn-warning" role="alert">{{ error || dailyState.error }}</p>
    <ReplyBlockerPanel v-if="dailyReplyBlocker" :initial="dailyReplyBlocker" :disabled="busy" allow-review @recover="run" />
    <p v-if="notice" role="status">{{ notice }}</p>
    <div class="mn-actions">
      <button :disabled="busy" @click="run(refresh)">{{ busy ? '处理中…' : '刷新 / 重试归档' }}</button
      >
    </div>
    <p class="mn-muted">
      刷新 / 重试归档：检查当前聊天变化，补交失败的归档；不调用模型。平时显示“已归档”即可，无需反复点击。
    </p>
    <details class="mn-card">
      <summary>生成诊断（{{ generationPauses.length }}）</summary>
      <p class="mn-muted">本机保留最近 24 次正文暂停记录，跨聊天汇总。只记时间、阶段、楼层数量和检查结果，不含聊天名、正文、提示词或密钥。</p>
      <div v-if="generationPauses.length" class="mn-actions">
        <button @click="exportGenerationPauses">导出诊断日志</button>
        <button @click="clearGenerationPauses">清空记录</button>
      </div>
      <p v-else>暂无暂停记录。</p>
      <details v-for="(entry, index) in generationPauses" :key="entry.time + '-' + index">
        <summary>{{ new Date(entry.time).toLocaleString() }} · {{ entry.reason }}</summary>
        <p>v{{ entry.version }} · {{ entry.type }} · {{ entry.floors }} 楼 · {{ entry.stage }}</p>
        <p>{{ entry.archive }} · 召回{{ entry.recall }} · 提示槽{{ entry.slot || '未检查' }}</p>
        <p v-if="entry.after">前情来源为{{ entry.after.source }}，候选 {{ entry.after.candidates }} 条，隐藏但无有效摘要 {{ entry.after.missing }} 楼。选入 {{ entry.after.nodes }} 条，写入 {{ entry.after.chars }} 字符。</p>
      </details>
    </details>
    <details class="mn-card">
      <summary>第一次使用：需要迁移什么？</summary>
      <ol>
        <li>停用原柏宝书，仅启用这个扩展，避免重复摘要和注入。</li>
        <li>打开原聊天，等状态变成“已归档”。正文、已有摘要会自动进入新库；旧聊天和旧库保留。</li>
        <li>
          只有曾在旧柏宝书导入知识库，才需要下方的“复制本角色知识库”。它不迁移聊天，不是归档的必要步骤。
        </li>
        <li>想换设备或备份时导出核心包，并另外备份宿主聊天和知识库。</li>
      </ol>
    </details>
    <div v-if="dailyState.conflict" class="mn-card">
      <p>当前聊天名称或绑定已改变。若只是给原聊天改名，请使用下方“聊天改名 / 接回已有档案”；只有真正创建了新路线，才选择“继承档案”。</p>
      <button
        :disabled="busy"
        @click="
          run(async () => {
            await chooseNewStory();
            await refresh();
          })
        "
      >
        作为独立新故事
      </button>
      <p>来源聊天（当前角色 / 群组已归档的聊天）</p>
      <fieldset :disabled="busy || loadingChoices" class="mn-branch-select">
        <BbsSelect v-model="branch" :options="choiceOptions" aria-label="来源聊天" />
      </fieldset>
      <p v-if="loadingChoices" class="mn-muted">正在读取聊天名称…</p>
      <p v-else-if="!choices.length" class="mn-muted">没有可选来源。请先回到原聊天完成归档，再回来选择；无需查找内部 ID。</p>
      <label
        >分叉点：继承开头多少条消息<input v-model.number="prefix" type="number" min="0" step="1" :max="selected?.suggested" :disabled="busy || !selected"
      /></label>
      <button
        class="mn-primary"
        :disabled="busy || loadingChoices || !selected || !Number.isInteger(prefix) || prefix < 0 || prefix > selected.suggested"
        @click="
          run(async () => {
            await confirmFork(branch, prefix);
            await refresh();
          })
        "
      >
        继承档案
      </button>
      <p class="mn-muted">
        “分叉”会继承开头指定条数的消息，之后两条路线独立发展，原聊天不变。你的消息、AI 回复和开场白各算一条，不是按对话轮数计算。
      </p>
      <p class="mn-muted">
        新分支有明确来源且身份、正文全部匹配时会自动继承并弹出结果提示；失败时可在这里手动处理。数量默认填两边聊天较短的长度，仅是建议值；若分叉后已聊了新内容，请改为分叉时保留的消息数。
        确认时仍会逐条核对消息身份和正文，不匹配就停止，不会靠同样的文字猜测来源。
      </p>
      <p class="mn-muted">
        “继承档案”会建立独立分支。
        “独立新故事”则不继承原分支身份。分叉会复制截止范围内来源有效的事件链、概要、最新进展及关联摘要，父子后续各自独立；自定义表暂不复制。
      </p>
    </div>
    <details class="mn-card">
      <summary>聊天改名 / 接回已有档案</summary>
      <p>聊天关联异常、只改名字或改名后误选过“继承档案”时，从这里接回原分支。当前已绑定的档案也可重新校验并修复关联。原事件链和自定义表仍属于原档案。</p>
      <button :disabled="busy" @click="run(loadReconnectChoices)">查找原档案（只读）</button>
      <template v-if="reconnectChoices.length">
        <BbsSelect v-model="reconnectChoice" :options="reconnectOptions" aria-label="改名前的原档案" />
        <button :disabled="busy || !reconnectChoice" @click="run(inspectReconnect)">预览接回（只读）</button>
      </template>
      <div v-if="reconnectPreview" class="mn-card">
        <p>原档案保存：{{ reconnectPreview.plan.messages }} 条正文 · {{ reconnectPreview.plan.summaries }} 条摘要 · {{ reconnectPreview.plan.events }} 条事件链 · {{ reconnectPreview.plan.tables }} 张表。</p>
        <p>已逐条核对原档案的全部消息身份和正文。接回后仍按原有来源有效性显示，不代表所有待审核项自动通过。</p>
        <p v-if="reconnectPreview.plan.displaced">当前连接将替换为原档案；当前分支及其中 {{ reconnectPreview.plan.displacedEvents }} 条事件完整保留为“未连接”，仍可导出或再次接回。</p>
        <button :disabled="busy" @click="run(applyReconnect)">确认是同一聊天，接回原档案</button>
      </div>
      <p class="mn-muted">不会按相同文字合并消息。若身份缺失、正文不同或聊天变短，预览会停止；先保留核心包和宿主聊天。备份只包含导出时的数据。</p>
    </details>
    <details class="mn-card">
      <summary>手动删除聊天档案</summary>
      <p>宿主聊天删除后，本机档案仍会保留。这里可清理不需要或建错的单个聊天档案；若其他分支仍依赖它，会阻止删除。</p>
      <button :disabled="busy" @click="run(loadDeletionChoices)">加载可清理档案</button>
      <template v-if="deletionChoices.length">
        <BbsSelect v-model="deletionChoice" :options="[{ value: '', label: '请选择要删除的聊天档案' }, ...deletionChoices]" aria-label="要删除的聊天档案" />
        <button :disabled="busy || !deletionChoice" @click="run(inspectDeletion)">预览删除范围</button>
      </template>
      <div v-if="deletionPreview" class="mn-card">
        <p>{{ deletionPreview.plan.labels.join(' / ') }}</p>
        <p>将删除 {{ deletionPreview.plan.messages }} 条正文版本、{{ deletionPreview.plan.summaries }} 条摘要版本、{{ deletionPreview.plan.events }} 条事件链、{{ deletionPreview.plan.tables }} 张自定义表。</p>
        <p v-if="deletionPreview.plan.retainedSources">另有 {{ deletionPreview.plan.retainedSources }} 条原文版本被其他档案共享，将保留原文及来源凭据，不影响其他档案。</p>
        <p class="mn-warning">永久删除，不能撤销。宿主聊天与其他档案保留；删除后不会自动重新建库，需要时可明确重新建档。</p>
        <button :disabled="busy" @click="run(applyDeletion)">永久删除这个聊天档案</button>
      </div>
    </details>
    <CoreBackupPanel />
    <CoreLibraryPanel />
    <details class="mn-card">
      <summary>数据包边界与恢复</summary>
      <p>核心包包含当前正文、摘要、事件、自定义表、宿主映射及仍被引用的来源证据。单档案包带齐必要共享内容；整库包还包含所有档案和非秘密设置。</p>
      <p>不含：宿主聊天文件、人物/物品/地点等聊天内状态、知识库文件/向量、API 密钥。它不是整套柏宝书备份。</p>
      <div class="mn-action-help">
        <button :disabled="busy || dailyState.pending" @click="run(cleanHistory)">清理已替换的历史数据</button>
        <small>一次整理旧库里的废弃版本、摘要依赖、视图节点和来源快照。保留各分支当前内容及实际使用的来源证据；完成后重新导出可缩小核心包。后台计算并校验后一次提交。</small>
      </div>
      <div class="mn-action-help">
        <button :disabled="busy" @click="run(inspectPackageSize)">分析核心包体积</button>
        <small>只读统计各类记录的大小，帮助定位历史索引或重复记录；不上传聊天内容。</small>
      </div>
      <div class="mn-action-help">
        <button :disabled="busy" @click="run(reorganize)">无损整理到新库</button>
        <small>保留全部分支、摘要版本和审核历史，复用重复内容与引用。完整核对后切换，原库保留。需要额外空间；整理期间请暂停编辑或生成。</small>
        <small v-if="reorganizeProgress" role="status">{{ reorganizeProgress }}</small>
      </div>
      <div v-if="packageSize" class="mn-card">
        <p>数据记录合计 {{ mib(packageSize.bytes) }} MiB · {{ new Date(packageSize.measuredAt).toLocaleString() }}</p>
        <table>
          <thead><tr><th>占用最多的内容</th><th>记录数</th><th>MiB</th></tr></thead>
          <tbody><tr v-for="entry in packageSize.stores.slice(0, 8)" :key="entry.store">
            <td>{{ sizeLabels[entry.store] }}</td><td>{{ entry.records }}</td><td>{{ mib(entry.bytes) }}</td>
          </tr></tbody>
        </table>
        <p class="mn-muted">旧版完整摘要视图 {{ packageSize.details.legacyViews }} 份；历史索引条目 {{ packageSize.details.selectionEntries }} 条。</p>
        <button :disabled="busy" @click="run(copyPackageSize)">复制体积统计</button>
        <small>统计不改动历史记录；复制内容仅含数量与字节数，可用于排查膨胀原因。</small>
      </div>
      <div class="mn-action-help">
        <button :disabled="busy" @click="run(copyKnowledge)">从旧柏宝书复制本角色知识库</button
        ><small>可选。复制当前角色的旧知识库及可复用向量，不调用模型、不删除旧库；无旧知识库可跳过。</small>
      </div>
      <div class="mn-action-help">
        <button :disabled="busy || dailyState.pending || !dailyState.branch" @click="run(() => download(true))">导出当前单档案</button>
        <small>仅导出当前聊天档案及其必要来源、共享内容，不带其他聊天档案或全库设置。</small>
      </div>
      <label>导入当前单档案<input type="file" accept=".json" :disabled="busy || !dailyState.scope" @change="(e) => run(() => restoreSingle(e))" /></label>
      <small>在当前库内恢复对应档案，不切换整库、不改其他档案。单文件上限 {{ BACKUP_MAX_MIB }} MiB。</small>
      <div class="mn-action-help">
        <button :disabled="busy" @click="run(() => download())">导出整库核心包</button
        ><small>导出当前活动库的全部故事和分支；等待正在进行的归档完成后再导出，才包含最新聊天。</small>
      </div>
      <label
        >恢复整库到新空库<input
          type="file"
          accept=".json"
          :disabled="busy"
          @change="(e) => run(() => restore(e))"
      /></label>
      <small
        >选择此前导出的核心包，单文件上限 {{ BACKUP_MAX_MIB }} MiB。先验证再切换活动库，失败不替换原库；不合并两个设备的修改。向量需按原设置重建，可能产生
        API 费用。</small
      >
    </details>
    <details v-if="dailyState.review || reviewView" class="mn-card">
      <summary>待审核摘要 · {{ dailyState.review }}</summary>
      <p>正文、消息身份或角色分类变化后，相关旧摘要可能待审核；依赖它们的事件也可能暂不显示。这不表示摘要或事件已删除。</p>
      <p class="mn-muted">加载和查看来源差异均只读，不归档、不调用模型、不修改审核结果。若突然出现大量待审核，请先导出核心包，再查看来源差异，不必逐条重新生成。</p>
      <button :disabled="busy || dailyState.pending || dailyState.conflict" @click="run(loadReviews)">加载待审核项（只读）</button>
      <div v-if="reviewView" class="mn-card">
        <button :disabled="busy" @click="run(previewHiddenRoles)">预览隐藏来源修复（只读）</button>
        <template v-if="roleRepair">
          <p v-if="!roleRepair.candidates.length">未发现符合条件的来源版本：需要当前仍隐藏的普通 AI 回复，且旧版系统来源的消息身份、完整正文与回复版本相同。</p>
          <template v-else>
            <p>发现 {{ roleRepair.candidates.length }} 处旧「系统」→ 当前「AI」差异，完整正文均相同。旧版未保存隐藏依据，请核对这些楼层原本是否都是 AI 回复。</p>
            <div style="max-height: 260px; overflow: auto">
              <p v-for="c in roleRepair.candidates" :key="c.before.revision">#{{ c.floor }} · 系统 → AI · {{ c.excerpt }}</p>
            </div>
            <p class="mn-muted">确认仅适用于列出的来源版本与当前分支；仍会检查正文、顺序、截止点和摘要依赖，不会调用模型。</p>
            <button :disabled="busy" @click="run(repairHiddenRoles)">确认这些楼层原本是 AI，修复来源</button>
          </template>
        </template>
      </div>
      <article
        v-for="m in pendingMemories.slice(reviewPage * 10, reviewPage * 10 + 10)"
        :key="m.id"
        class="mn-card"
      >
        <p>L{{ m.level }} · {{ reviewStates.get(m.id) === 'needs_rebuild' ? '需要重建' : '需要审核' }}</p>
        <p>{{ m.content.slice(0, 180) }}</p>
        <button :disabled="busy" @click="run(() => inspectReview(m.id))">查看来源差异</button>
        <div v-if="difference?.id === m.id" class="mn-review-difference" role="status">
          <strong>只读检查：{{ difference.value.floor !== undefined && difference.value.floor >= 0 ? `原来源楼层 #${difference.value.floor}` : '来源与依赖' }}</strong>
          <p>{{ difference.value.explanation }}</p>
          <template v-for="side in (['before', 'after'] as const)" :key="side">
            <p v-if="difference.value[side]">{{ side === 'before' ? '原版本' : '当前对照' }} · {{ roleNames[difference.value[side]!.role] }}<template v-if="difference.value[side]!.length !== undefined"> · {{ difference.value[side]!.length }} 字</template></p>
            <pre v-if="difference.value[side]">{{ difference.value[side]!.excerpt }}</pre>
          </template>
          <small>片段仅在本机显示；引号和反斜线用于显示换行、空格等差异。这里只展示首处差异，没有自动确认兼容。</small>
        </div>
        <div class="mn-actions">
          <p v-if="m.sourceRecovery">原生成基线缺失：请使用本页上方“核对并保留”按钮进行人工确认。</p>
          <button
            v-if="!m.sourceRecovery && ['needs_review', 'needs_rebuild'].includes(reviewStates.get(m.id) ?? '')"
            :disabled="busy"
            @click="run(() => review(m.id, 'keep'))"
          >
            保留摘要（仅当前版本）</button
          ><button :disabled="busy" @click="run(() => review(m.id, 'rebuild'))">
            {{ m.level ? '重建本层' : '重新生成' }}（调用模型）
          </button>
        </div>
      </article>
      <div v-if="reviewView" class="mn-actions">
        <button :disabled="reviewPage === 0" @click="reviewPage--">上一页</button
        ><span>{{ reviewPage + 1 }}</span
        ><button :disabled="(reviewPage + 1) * 10 >= pendingMemories.length" @click="reviewPage++">
          下一页
        </button>
      </div>
    </details>
  </section>
</template>

<style scoped>
.mn-branch-select { border: 0; padding: 0; margin: 0; min-width: 0; }
.mn-review-difference { margin: 14px 0; padding: 14px; border-left: 3px solid var(--SmartThemeBorderColor, #6b9295); background: #ffffff06; border-radius: 8px; }
.mn-review-difference pre { white-space: pre-wrap; overflow-wrap: anywhere; font-size: .85em; }
</style>
