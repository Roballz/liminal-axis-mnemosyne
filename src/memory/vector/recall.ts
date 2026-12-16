import { personNames } from './local-signals';
import { prioritizeRrf } from './contextRecall';
import { abortable } from './abort';
import type { SummaryTags } from '../contextTags';
import { memory } from '../store';
import { sameSourceSnapshot } from '../source-snapshot';
import { toast } from '@/st/toast';
import { dailyInstalled, hostScope, syncDaily, canonicalLeaves, recallHostVersion, syncedEventProjection, newerRecallProjection, swipeRecallPrefix } from '@/mnemosyne/bridge';
import { activeLibrary } from '@/mnemosyne/db';
import { current } from '@/mnemosyne/canonical';
import { fingerprint as digest } from '@/mnemosyne/model';
import { eventView, wrapEvents, type EventCard } from '@/mnemosyne/events';
import { settings as dailySettings } from '@/mnemosyne/jobs';
/**
 * 阻塞式向量召回:生成主回复前,按用户输入 + 近期上下文检索相关旧记忆,注入主对话。
 *
 * 管线(全程阻塞,对齐既定方案,不做预取/异步):
 *  1. 必经 Query 重写得到 INTENT + 多条 Q，各 Q embed；失败结束本轮召回。
 *  2. 向量多 Q max 融合 + 当前聊天本地 BM25，分别保留候选榜。
 *  3. 开启 BM25 时，两路去重 + RRF 截取候选，用重点 Q（可选）和 INTENT 对候选原文 rerank。
 *  4. 先选原文，再依次从本地、RRF 和向量榜补摘要，组内按楼层升序注入。
 *  5. 所有条目共享身份去重与注入总额；BM25/向量都排除当前全文窗口。
 *
 * 失败/未配置全程静默降级(仅清空召回槽),向量是增强项,绝不阻断生成。
 */

import { getContext, type STMessage } from '@/st/context';
import { apiSettings, engineActiveHere } from '@/api/settings';
import type { VecHit } from '@/api/baibaoku';
import { vecSearch } from './store';
import { deriveMemory, getLeaf, leafValid } from '../apply';
import { MEMORY_BRIEFING_NOTE, MEMORY_BRIEFING_END } from '../prompts';
import { embedTexts, encodeFloat32Base64, rerankDocuments } from './embed';
import { queryContextRequest, recallInputChat, rewriteQuery, type RewriteResult } from './rewrite';
import { collectLeaves, ensureRecallIndex } from './index';
import { searchBm25 } from './bm25';
import { candidateKey, fuseCandidates, normalizeHybridLimits, selectRecall, type HybridHit, type RankedHit } from './hybrid';
import { currentBundleHashes, currentChatId, currentChatScope, currentVectorDb, recallScopes } from './scope';
import { isAiFloor, resolveKeepStart } from '../engine';
import { cleanBody, compactTimeLabel, latestStoryTime, splitTimeLabel } from '../timeTag';
import { relativeTimeLabel } from '../timeRel';
import { normalizeRecallInjectionDepth } from './depth';
import { RECALL_CACHE_STORAGE_KEY } from './cache';
import { eligibleKnowledge, embeddingIdentity, knowledgeDebug, knowledgeFingerprint, listKnowledgeMetadata, searchKnowledge } from './knowledge';
import {
  previewOf,
  recallDebug,
  resetRecallDebug,
  restoreRecallDebug,
  setRecallEmbedding,
  setRecallBm25,
  setRecallFusion,
  setRecallInjected,
  setRecallRerank,
  setRecallRewrite,
  setRecallStatus,
  type RecallDebug,
  type RecallDebugRerankHit,
} from './debug';

// 注入槽位:贴近历史摘要层(顶部附近),与 inject.ts 的历史摘要同一区域但独立 key。
const RECALL_INJECT_KEY = 'mnemosyne_vector_recall';
const IN_CHAT = 1;
const ROLE_SYSTEM = 0;

/** 当前召回注入深度;运行时再归一化,兼容用户正在编辑输入框时产生的临时非法值。 */
function recallInjectionDepth(): number {
  return normalizeRecallInjectionDepth(apiSettings.vector.recall.injectionDepth);
}

/**
 * 命中来源标记:
 *  - scope 等于当前聊天 → 本聊天命中,显示楼层号「#5」(msgIndex 即当前楼层号);
 *  - 否则(bundle:<hash>)→ 来自「带数据建新对话」冻结的旧聊天快照,显示「旧档」。
 * 旧聊天的真实名字/楼层号未追踪(bundle 只存 hash),故统一标「旧档」让用户知道非本聊天。
 */
function sourceLabel(hit: HybridHit, selfScope: string | null): string {
  if (selfScope && hit.scope === selfScope) {
    return typeof hit.msgIndex === 'number' && hit.msgIndex >= 0 ? `#${hit.msgIndex}` : '本聊天';
  }
  return '旧档';
}

/** 当前保留窗口内、已发全文的叶子 id(召回要排除它们,避免与全文重复)。 */
function windowLeafIds(chat: STMessage[], snapshot?: ReturnType<typeof canonicalLeaves>): string[] {
  const keepStart = resolveKeepStart(chat);
  const ids: string[] = [];
  // Snapshot once, never reserialize the full archive and scan all leaves per floor.
  const canonicalByFloor = dailyInstalled() ? new Map((snapshot ?? canonicalLeaves()).map(l => [l.msgIndex, l.leafId])) : null;
  for (let i = 0; i < chat.length; i++) {
    if (chat[i]?.extra?.bbs_omit) continue;
    if (chat[i]?.is_system === true && (!apiSettings.autoHideEnabled || i < keepStart)) continue;
    if (leafValid(chat[i])) {
      const key = canonicalByFloor ? canonicalByFloor.get(i) : getLeaf(chat[i])!.id;
      if (key) ids.push(key);
    }
  }
  return ids;
}

/** 当前聊天 AI 楼数(与 keepRecent/minAiFloors 同口径:只数 AI 消息)。 */
function aiFloorCount(chat: STMessage[]): number {
  let n = 0;
  for (const m of chat) if (isAiFloor(m)) n++;
  return n;
}

/**
 * 本回合是否值得跑召回。带数据建新对话的旧档(bundle)始终值得召回——里面是当前聊天没有的旧记忆,
 * 不受任何阈值限制,直接放行。无 bundle 时才看本聊天是否有「窗口外」可召的旧楼:
 *  - resolveKeepStart===0:没有任何 AI 楼被推出滑动窗口,全在窗口内全文发送,
 *    召回的旧楼都会被 windowLeafIds 排除掉,纯属浪费(重写+embed+search+rerank 的额度与延迟)→ 跳过。
 *  - AI 楼数 < minAiFloors(用户设的起召门槛):早期剧情旧记忆少,用户嫌没必要 → 跳过。
 * 任一跳过条件命中即返回 false;否则 true。
 */
function recallWorthRunning(chat: STMessage[]): boolean {
  if (currentBundleHashes().length > 0) return true; // 旧档无条件召回
  if (resolveKeepStart(chat) === 0) return false; // 全在窗口内,无窗口外旧楼可召
  const min = Math.max(0, apiSettings.vector.recall.minAiFloors);
  if (min > 0 && aiFloorCount(chat) < min) return false; // 未达用户起召门槛
  return true;
}

/** 轻量稳定 hash(FNV-1a,16 进制),与 index.ts 同口径。用于缓存 key 的内容指纹。 */
function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 召回结果缓存:重新生成 / 翻页(swipe)时召回输入一字不变,直接复用上次结果,
 * 省掉重写+embed+search+rerank 的额度与时间。只存「最近一次」一条,key 不匹配即覆盖。
 *
 * key 校验当前库/故事/分支、截至用户输入的正文、有效候选/标签/关联事件、计划和设置。
 * 不直接使用整个档案 Head/epoch:它们会随本轮回答追加或 swipe 改变。
 * 命中前仍同步并验证当前档案权限；缓存不赋予旧摘要跨版本发送的权限。
 */
interface RecallCache {
  key: string;
  text: string;
  debug: RecallDebug;
}

// 暂存到 localStorage:切后台被浏览器丢弃、刷新、开新标签页后召回缓存仍在,免得白白重召回。
// 跨天/跨标签的残留无副作用:key 已含 chatId+楼层+内容哈希+参数指纹,对不上只会重算,绝不误命中。
// (不违反「设置别用 localStorage」那条——那是设置要跨设备同步必走服务器;召回缓存是本机临时结果,无需同步。)
// 失败全静默(隐私模式/配额满):退化为无缓存,绝不影响召回主流程。
function loadRecallCache(): RecallCache | null {
  try {
    const raw = localStorage.getItem(RECALL_CACHE_STORAGE_KEY);
    const cached = raw ? JSON.parse(raw) as RecallCache : null;
    return cached && typeof cached.key === 'string' && typeof cached.text === 'string' &&
      typeof cached.debug?.status === 'string' ? cached : null;
  } catch {
    return null;
  }
}

function saveRecallCache(cache: RecallCache): void {
  try {
    localStorage.setItem(RECALL_CACHE_STORAGE_KEY, JSON.stringify(cache));
  } catch {
    /* 配额满/不可用:放弃持久化,本次仅本进程内有效 */
  }
}

/**
 * 召回参数指纹:覆盖全部影响最终注入文本的档位参数。
 * 注入深度只改变同一文本的位置,不改变检索结果,故不计入并可直接复用缓存。
 */
function recallParamFingerprint(cfg: typeof apiSettings.vector.recall): string {
  return [
    cfg.rerankCandidates,
    cfg.bm25Candidates,
    cfg.pageRankEnabled,
    cfg.fusionCandidates,
    cfg.bm25Count,
    cfg.rrfCount,
    cfg.localContextEnabled, cfg.localParticipantWeight, cfg.rrfAssociationBoost,
    cfg.rrfContextEnabled, cfg.rrfOtherEmbeddingThreshold, cfg.rrfBm25Exemption,
    cfg.embeddingThreshold,
    cfg.rerankThreshold,
    cfg.fullTextCount,
    cfg.finalRecallCount,
  ].join(',');
}

/**
 * 构造当前轮的缓存 key。取「最新 user 楼层」需从后往前扫第一条 is_user——
 * 重生成时末尾可能是待替换的 AI 楼/系统楼,直接取 chat[length-1] 会取错。
 * 上一条 AI 文本 = 该 user 楼**之前**第一条非 user 楼(没有则空)。
 * ⚠️ 不能取 user 之后那条:swipe 时那正是被重生成、内容每次都变的当前 AI 楼,
 *    取了它缓存永不命中、白做。取 user 之前的稳定 AI 楼才对。
 * 缺 chatId 或无 user 楼 → 返回 null,本轮不走缓存(照常实算)。
 */
function buildRecallCacheKey(chat: STMessage[], cfg: typeof apiSettings.vector.recall): string | null {
  const chatId = currentChatId();
  if (!chatId) return null;

  let userIdx = -1;
  for (let i = chat.length - 1; i >= 0; i--) {
    if (chat[i]?.is_user) {
      userIdx = i;
      break;
    }
  }
  if (userIdx < 0) return null;

  const userText = chat[userIdx]?.mes ?? '';
  let aiText = '';
  for (let i = userIdx - 1; i >= 0; i--) {
    if (isAiFloor(chat[i])) {
      aiText = chat[i]?.mes ?? '';
      break;
    }
  }

  return `${chatId}|${userIdx}|${fnv1a(userText)}|${fnv1a(aiText)}|${recallParamFingerprint(cfg)}`;
}

export interface RecallResult {
  status: '跳过' | '无需召回' | '未命中' | '复用缓存' | '召回完成' | '降级召回' | '召回失败' | '已取消';
  reason?: string;
  text?: string;
}
interface ActiveRecall {
  key: string;
  controller: AbortController;
  promise: Promise<RecallResult>;
  result?: RecallResult;
  forGeneration: boolean;
  chat: STMessage[];
  scope: string;
  visibleSummaries: Set<string>;
  hideAfterRecall?: () => Promise<void>;
}
let activeRecall: ActiveRecall | null = null;
let recallEpoch = 0;

function cancelActiveRecall(reason: string): void {
  if (!activeRecall) return;
  const run = activeRecall;
  activeRecall = null;
  run.controller.abort(new Error(reason));
  setRecallInjected('');
  for (const key of ['summaryStatus', 'knowledgeStatus'] as const)
    if (['待检索', '已命中', '已注入', '降级注入'].includes(recallDebug[key] ?? '')) recallDebug[key] = '已取消';
  const stage = recallDebug.status.startsWith('进行中…') ? recallDebug.status.slice('进行中…'.length) : '';
  recallDebug.detail = `${reason}${stage ? `（阶段：${stage}）` : ''}`;
  setRecallStatus('召回失败：已取消');
}

// 只在写入成功后报告。先释放本轮，随后到达的派生通知和同一批的后续楼层不会重复提示。
export function interruptRecallForSummary(action: '重新生成' | '编辑' | '删除' | '批量写入'): void {
  const run = activeRecall;
  if (!run || run.controller.signal.aborted || !recallDebug.status.startsWith('进行中') ||
      getContext()?.chat !== run.chat || hostScope() !== run.scope) return;
  const reason = `因${action}摘要，本次记忆召回已中断`;
  run.result = { status: '已取消', reason };
  cancelActiveRecall(reason);
  if (!run.forGeneration) toast(reason, 'warning');
}

/** 只保留一次窗口同步意图，执行时再按当前聊天计算范围。摘要写入不等待召回。 */
export function deferRecallHiding(chat: STMessage[], hide: () => Promise<void>): boolean {
  if (!activeRecall || activeRecall.chat !== chat || activeRecall.scope !== hostScope()) return false;
  activeRecall.hideAfterRecall = hide;
  return true;
}

/** 只登记引擎已核对的首次可见补摘，不能把旧摘要加入事件的操作当成新增。 */
export function recordVisibleSummary(id: string) {
  activeRecall?.visibleSummaries.add(id);
}

/** 自动关联会复制事件元数据、写入新版本。只扣除本轮新增的有效 AI 链接，
 * 逐项核对旧成员、旧材料、事件正文、手动解除记录和审核状态。 */
function sameRecallEvents(before: EventCard[], after: EventCard[], visible: Set<string>) {
  return before.length === after.length && before.every((prior, i) => {
    const next = after[i];
    if (prior === next) return true;
    if (next.members.length <= prior.members.length || !visible.size)
      return sameSourceSnapshot(next, prior);
    if (next.chain.id !== prior.chain.id || next.blocked || next.needsReview ||
        next.meta.epoch <= prior.meta.epoch || !next.memberDetails) return false;
    const added = new Set(next.memberDetails.filter(m => m.level === 0 && visible.has(m.hostId) &&
      m.tags?.eventIds.includes(next.chain.id)).map(m => m.id));
    if (added.size !== next.members.length - prior.members.length ||
        !next.members.some(m => added.has(m.memory) && m.epoch === next.meta.epoch &&
          m.snapshot === next.meta.snapshot && m.cutoff === next.meta.cutoff)) return false;
    const members = next.members.filter(m => !(added.has(m.memory) && m.origin === 'ai' &&
      m.active && !m.locked && m.kind === 'progress' && m.epoch > prior.meta.epoch && m.epoch <= next.meta.epoch));
    const { id, created, epoch, snapshot, cutoff } = prior.meta;
    return sameSourceSnapshot({ ...next, meta: { ...next.meta, id, created, epoch, snapshot, cutoff },
      members, memberDetails: next.memberDetails.filter(m => !added.has(m.id)) }, prior);
  });
}

/** 召回是否在当前聊天生效。 */
function recallActiveHere(): boolean {
  if (!engineActiveHere()) return false; // 插件总开关关 / 当前角色被排除 → 不召回
  if (!apiSettings.vector.enabled) return false;
  return !!currentVectorDb() && recallScopes().length > 0;
}

/** 这种生成类型是否该触发召回:只在产出新正文的生成前召回。 */
export function shouldRecallForType(type: string | undefined): boolean {
  // 续写/安静/扮演不需要召回旧记忆(continue 接着写、quiet/impersonate 非剧情推进)
  return type !== 'continue' && type !== 'quiet' && type !== 'impersonate';
}

/** 清空召回注入槽(降级/未命中/切聊天时)。 */
export function clearRecallInjection(reason = '聊天、记忆或设置已改变，本轮召回已取消'): void {
  recallEpoch++;
  cancelActiveRecall(reason);
  getContext()?.setExtensionPrompt?.(RECALL_INJECT_KEY, '', IN_CHAT, recallInjectionDepth(), false, ROLE_SYSTEM, null);
}

/** 仅由当前生成入口传入；单独召回时自行同步。 */
export type RecallArchive = { view: Awaited<ReturnType<typeof syncDaily>> } | { error: unknown; prefix?: boolean };

/**
 * 执行一次阻塞召回并写注入槽。在生成拦截器放行路径里 await。
 * 失败只影响本次召回，基础记忆由生成入口独立核验。
 */
export async function runVectorRecall(signal?: AbortSignal, archive?: RecallArchive): Promise<RecallResult> {
  if (!recallActiveHere()) {
    clearRecallInjection();
    return { status: '跳过' };
  }
  const database = currentVectorDb();
  if (!database) return { status: '跳过' };

  const ctx = getContext();
  const chat = ctx?.chat ?? [];
  const fn = ctx?.setExtensionPrompt;
  if (!chat.length) return { status: '跳过' };
  if (typeof fn !== 'function') return { status: '召回失败', reason: '宿主注入接口不可用' };

  // 同一轮重复进入必须一起等待；新一轮则取消旧任务，不能被悬挂的布尔锁直接放行。
  const key = JSON.stringify([database, currentChatId(), recallHostVersion(), apiSettings.vector,
    apiSettings.keepRecent, apiSettings.autoHideEnabled, apiSettings.customStripTags, apiSettings.bodyStartTag, apiSettings.bodyEndTag]);
  if (activeRecall?.key === key && !activeRecall.controller.signal.aborted) return activeRecall.promise;
  cancelActiveRecall('已开始新一轮召回，旧任务已取消');
  const run: ActiveRecall = { key, chat, scope: hostScope(), visibleSummaries: new Set(), forGeneration: !!archive,
    controller: new AbortController(), promise: Promise.resolve({ status: '已取消' }) };
  activeRecall = run;
  const onAbort = () => run.controller.abort(new Error('召回已取消'));
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  resetRecallDebug();
  run.promise = Promise.resolve().then(async () => {
    run.controller.signal.throwIfAborted();
    return abortable(executeVectorRecall(run, archive), run.controller.signal);
  }).catch(error => {
    if (activeRecall !== run) return;
    console.warn('[柏宝书向量] 召回失败(降级为不召回):', error);
    setRecallInjected('');
    for (const key of ['summaryStatus', 'knowledgeStatus'] as const)
      if (['待检索', '已命中', '已注入', '降级注入'].includes(recallDebug[key] ?? '')) recallDebug[key] = '未注入';
    const stage = recallDebug.status.replace('进行中…', '');
    const reason = ['归档', '补索引', '检索', '重排', 'Query 重写', 'embedding'].includes(stage) ? stage : '召回异常';
    run.result = signal?.aborted ? { status: '已取消' } : { status: '召回失败', reason };
    recallDebug.detail = error instanceof Error ? error.message : String(error);
    setRecallStatus(signal?.aborted ? '召回失败：已取消' : `召回失败：${stage.includes('embedding') ? 'embedding' : stage.includes('Query') ? 'Query' : '请看详情'}`);
    // 宿主写槽异常也必须经过 finally 释放本轮，不能留下永久占用。
    try { fn(RECALL_INJECT_KEY, '', IN_CHAT, recallInjectionDepth(), false, ROLE_SYSTEM, null); }
    catch { /* 已记录失败；宿主暂不可写。 */ }
  }).finally(() => {
    signal?.removeEventListener('abort', onAbort);
    if (activeRecall !== run) {
      // 同一聊天的新召回接手尚未执行的隐藏；切换聊天后绝不触碰新窗口。
      if (run.hideAfterRecall && activeRecall?.chat === chat && activeRecall.scope === run.scope)
        activeRecall.hideAfterRecall ??= run.hideAfterRecall;
      return;
    }
    if (recallDebug.status.startsWith('进行中')) {
      setRecallStatus('召回失败：内容已变');
      for (const key of ['summaryStatus', 'knowledgeStatus'] as const)
        if (['待检索', '已命中'].includes(recallDebug[key] ?? '')) recallDebug[key] = '未注入';
    }
    activeRecall = null;
    if (run.hideAfterRecall && getContext()?.chat === chat && hostScope() === run.scope &&
        engineActiveHere() && apiSettings.autoHideEnabled) {
      return run.hideAfterRecall().catch(error => console.warn('[柏宝书] 召回后同步隐藏失败', error));
    }
  }).then(() => run.controller.signal.aborted ? { status: '已取消', reason: run.result?.reason } as const
    : run.result ?? { status: '召回失败', reason: '召回期间内容已变' } as const);
  return run.promise;
}

async function executeVectorRecall(run: ActiveRecall, archive?: RecallArchive): Promise<void> {
  const signal = run.controller.signal;
  const database = currentVectorDb()!;
  const ctx = getContext()!;
  const chat = recallInputChat(ctx.chat);
  const fn = ctx.setExtensionPrompt!;
  const epoch = ++recallEpoch;
  fn(RECALL_INJECT_KEY, '', IN_CHAT, recallInjectionDepth(), false, ROLE_SYSTEM, null);

  let summaryFailure = '';
  const degraded: string[] = [];
  const failSummary = (status: string, error?: unknown) => {
    summaryFailure = status;
    recallDebug.summaryStatus = status;
    degraded.push(status);
    if (error) recallDebug.detail += `${String(error)}\n`;
  };
  let canonicalView: Awaited<ReturnType<typeof syncDaily>> | null = null;
  const prefix = archive && 'error' in archive && archive.prefix ? swipeRecallPrefix() : undefined;
  let canonicalLib: Awaited<ReturnType<typeof activeLibrary>> | null = null;
  let preparedEvents: EventCard[] | undefined;
  if (dailyInstalled()) {
    setRecallStatus('进行中…归档');
    try {
      if (prefix) { canonicalView = prefix.view; preparedEvents = prefix.cards; }
      else if (archive && 'error' in archive) throw archive.error;
      // 生成入口刚核验过的同一档案无需再读库、刷新注入。来源发生变化则重新同步。
      if (archive && 'view' in archive) {
        const lib = await activeLibrary();
        signal.throwIfAborted();
        const projection = syncedEventProjection(lib, archive.view);
        if (projection) {
          canonicalLib = lib;
          canonicalView = archive.view;
          preparedEvents = projection.cards;
        }
      }
      canonicalView ??= await syncDaily();
    } catch (error) { signal.throwIfAborted(); failSummary('归档失败', error); }
  }
  signal.throwIfAborted();
  if (canonicalView && !canonicalLib) {
    try { canonicalLib = await activeLibrary(); }
    catch (error) { signal.throwIfAborted(); failSummary('档案读取失败', error); canonicalView = null; }
  }
  const canonicalHost = recallHostVersion();
  const canonicalPolicy = JSON.stringify(dailySettings);
  const cfg = normalizeHybridLimits({ ...apiSettings.vector.recall });
  const knowledgeConfig = { ...apiSettings.vector.knowledge };
  const scopes = recallScopes();
  const sourceChat = currentChatId();
  const settingsKey = () => JSON.stringify([apiSettings.vector.recall, apiSettings.vector.knowledge, embeddingIdentity(),
    apiSettings.vector.queryRewrite, apiSettings.vector.rerank, apiSettings.keepRecent, apiSettings.autoHideEnabled, apiSettings.customStripTags, apiSettings.bodyStartTag, apiSettings.bodyEndTag,
    apiSettings.vector.queryRewriteMaxTokens, apiSettings.vector.queryRewriteJailbreak, apiSettings.prompts.jailbreak]);
  const settingsAtStart = settingsKey();
  const sourceKey = buildRecallCacheKey(chat, cfg);
  // 本轮候选与关联数据固定；可见近期补摘不加入本轮，也不改写已选旧记忆。
  const canonicalAtStart = prefix?.leaves ?? canonicalLeaves();
  const excluded = new Set(windowLeafIds(chat, canonicalAtStart));
  const eligibleLeaves = (currentChat: STMessage[], projection: typeof canonicalAtStart, omitted = new Set(windowLeafIds(currentChat, projection))) => {
    return collectLeaves(currentChat, projection).filter(l => !omitted.has(l.leafId) &&
      (!dailyInstalled() || (l.msgIndex >= 0 && l.msgIndex < currentChat.length)));
  };
  const leaves = eligibleLeaves(chat, canonicalAtStart, excluded);
  const now = latestStoryTime(chat);
  const leafFingerprint = (projection = canonicalLeaves(), items = eligibleLeaves(recallInputChat(getContext()?.chat ?? []), projection)) => {
    const tags = new Map(projection.map(l => [l.leafId, l.tags]));
    return JSON.stringify(items.map(l => [l.leafId, l.docHash, l.payloadHash, l.msgIndex,
      dailyInstalled() ? tags.get(l.leafId) : getLeaf(getContext()?.chat?.[l.msgIndex])?.tags]));
  };
  const leafVersion = leafFingerprint(canonicalAtStart, leaves);
  const stillCurrent = () => (!dailyInstalled() || (canonicalHost === recallHostVersion() && canonicalPolicy === JSON.stringify(dailySettings))) && !signal.aborted && epoch === recallEpoch && recallActiveHere() &&
    currentVectorDb() === database && currentChatId() === sourceChat && settingsKey() === settingsAtStart && JSON.stringify(recallScopes()) === JSON.stringify(scopes) &&
    (dailyInstalled() || (buildRecallCacheKey(getContext()?.chat ?? [], cfg) === sourceKey && leafFingerprint() === leafVersion));
  const localById = new Map(leaves.map(l => [l.leafId, l]));
  const relevantEvents = (cards: EventCard[]) => cards.filter(c => c.members.some(m => localById.has(m.memory)));
  let eventCards: EventCard[] = [];
  if (canonicalView) {
    try { eventCards = relevantEvents(preparedEvents ?? (await eventView(canonicalLib!, canonicalView, false, undefined, false,
      { validity: prefix?.validity })).cards); }
    catch (error) { signal.throwIfAborted(); failSummary('事件读取失败', error); canonicalView = null; }
  }
  if (!stillCurrent()) return;
  let files: Awaited<ReturnType<typeof listKnowledgeMetadata>> = [];
  let knowledgeStoreReady = true;
  if (knowledgeConfig.enabled) {
    try { files = await listKnowledgeMetadata(database); }
    catch { signal.throwIfAborted(); knowledgeStoreReady = false; knowledgeDebug.status = '读取失败'; }
  }
  if (!stillCurrent()) return;
  const fingerprint = knowledgeFingerprint(files);
  const summaryWanted = recallWorthRunning(chat) && (!dailyInstalled() || !!canonicalView);
  recallDebug.summaryStatus = summaryFailure || (summaryWanted ? '待检索' : '无需召回');
  const knowledgeWanted = eligibleKnowledge(files, knowledgeConfig).length > 0;
  recallDebug.knowledgeStatus = !knowledgeStoreReady ? '读取失败' : knowledgeWanted ? '待检索' : knowledgeConfig.enabled ? '无可用索引' : '未启用';
  if (!summaryWanted && !knowledgeWanted) {
    run.result = summaryFailure || !knowledgeStoreReady ? { status: '召回失败', reason: summaryFailure || '知识库读取失败' }
      : { status: '无需召回' };
    setRecallStatus(run.result.status);
    return;
  }
  // 使用实际召回依赖的指纹，既允许同轮重 roll，又拒绝来源/权限/候选变化后的旧文本。
  // 只保存摘要指纹，避免把百万字正文或设置中的密钥重复写入 localStorage。
  // A swipe can leave the answer being replaced at the end of the live chat.
  // Its aliases and new characters must not affect this turn or its cache.
  const tailChangesPeople = ctx.chat.slice(chat.length).some(message => {
    const delta = getLeaf(message)?.delta;
    return delta?.npcs || delta?.protagonist?.aliases;
  });
  const roster = tailChangesPeople ? deriveMemory(chat) : memory;
  const people = [{ name: ctx.name1 ?? '', aliases: roster.protagonist.aliases }, ...roster.npcs]
    .filter(p => p.name).map(p => ({ name: p.name, aliases: p.aliases ? [...p.aliases] : undefined }));
  const contextRequest = queryContextRequest(cfg, summaryWanted);
  const cacheKey = sourceKey && knowledgeStoreReady && (!dailyInstalled() || canonicalView) ? `hybrid-v13|${await digest([
    database, scopes, sourceKey, settingsAtStart, fingerprint, summaryWanted, leafVersion,
    canonicalView ? [canonicalLib!.db.name, canonicalView.branch.story, canonicalView.branch.id,
      canonicalPolicy] : null,
    chat.map((m, i) => {
      const ref = canonicalView?.refs[i];
      const archived = ref && canonicalView!.sources.get(ref.revision);
      // Capture and host use the same raw body. If evidence is unavailable or
      // differs, include the live input so this path cannot falsely hit cache.
      const body = archived && archived.content === m.mes ? [ref, archived.fingerprint] : [ref, null, m.mes];
      return [m.name, m.is_user, m.is_system, m.swipe_id, body, m.extra?.bbs_omit,
        m.extra?.type, m.extra?.bbs_internal_notice, leafValid(m) ? getLeaf(m) : null];
    }),
    // Every plan input is already included in the exact leaf/delta snapshot
    // above. Replaying the entire chat just to hash its derived plans is redundant.
    ctx.name1, ctx.name2, people, memory.summaries, now, eventCards, contextRequest.events ?? null,
  ])}` : null;
  if (!stillCurrent()) return;
  const cached = cacheKey ? loadRecallCache() : null;
  let reuse = cached?.key === cacheKey;
  if (reuse) {
    try {
      if (knowledgeConfig.enabled && knowledgeFingerprint(await listKnowledgeMetadata(database)) !== fingerprint) reuse = false;
      if (canonicalView && (canonicalLib !== await activeLibrary() || !await current(canonicalLib!, canonicalView))) reuse = false;
    } catch (error) {
      signal.throwIfAborted(); reuse = false;
      recallDebug.detail += `缓存校验失败：${String(error)}\n`;
    }
  }
  if (cached && reuse) {
    if (!stillCurrent() || (prefix && !prefix.current())) return;
    fn(RECALL_INJECT_KEY, cached.text, IN_CHAT, recallInjectionDepth(), false, ROLE_SYSTEM, null);
    restoreRecallDebug(cached.debug);
    knowledgeDebug.hits = [];
    knowledgeDebug.status = '复用缓存';
    setRecallStatus('复用缓存');
    run.result = { status: '复用缓存', text: cached.text };
    return;
  }
  // 召回前先补齐窗口外缺失的向量索引(载入老聊天/向量后开 → 旧叶子可能从未索引),
  // 否则这些旧剧情会直接漏召回。只阻塞窗口外,窗口内交给防抖增量。
  let summaryReady = summaryWanted;
  if (summaryWanted && !prefix) {
    setRecallStatus('进行中…补索引');
    try { await ensureRecallIndex(signal, !!canonicalView); }
    catch (error) {
      signal.throwIfAborted();
      summaryReady = false;
      failSummary('索引失败', error);
      console.warn('[柏宝书] 摘要索引不可用，继续其他召回路线', error);
    }
  }
  if (!stillCurrent()) return;

  // 1) 查询重写(强制启用,无降级):得多条 query 向量 + rerank 用的 query 文本。
  // 重写失败/无 query 会抛错 → 落到外层 catch,清空注入槽、结束本次召回。
  const { queryVectors, rerankQuery, queries, queryPeople, context, focusQueryIndex } = await resolveQueryVectors(signal, chat, contextRequest);
  if (!stillCurrent()) return;
  if (!queryVectors.length) {
    throw new Error('Embedding 未产出查询向量');
  }

  let knowledgeText = '';
  let knowledgeFailed = !knowledgeStoreReady;
  knowledgeDebug.hits = [];
  const exclude = [...excluded], selfScope = currentChatScope();
  const canonicalById = new Map(canonicalAtStart.map(l => [l.leafId, l]));
  const memberEvents = new Map<string, string[]>();
  const safeEvents = eventCards.filter(card => !card.blocked && !card.needsReview);
  for (const card of safeEvents) {
    for (const member of card.members) {
      const ids = memberEvents.get(member.memory) ?? [];
      ids.push(card.chain.id); memberEvents.set(member.memory, ids);
    }
  }
  const daily = dailyInstalled();
  function tagsFor(id: string, floor: number | null): SummaryTags {
    const leaf = daily ? undefined : getLeaf(chat[floor ?? -1]);
    const tags = daily ? canonicalById.get(id)?.tags : leaf?.id === id ? leaf.tags : undefined;
    return { ...(tags ?? { version: 1 as const }), planIds: [], eventIds: daily ? memberEvents.get(id) ?? [] : tags?.eventIds ?? [] };
  }
  const tagHit = <T extends HybridHit>(hit: T): T => hit.scope === selfScope
    ? { ...hit, tags: tagsFor(hit.leafId, localById.get(hit.leafId)?.msgIndex ?? null) } : hit;
  const lexicalWanted = summaryWanted && cfg.bm25Candidates > 0 && !!selfScope;
  const vectorWanted = summaryReady && cfg.rerankCandidates > 0;
  const focus = focusQueryIndex !== undefined && selfScope && cfg.finalRecallCount > 0 && cfg.fullTextCount > 0 &&
    (!lexicalWanted || cfg.fusionCandidates > 0) ? { index: focusQueryIndex, scope: selfScope } : undefined;
  setRecallStatus('进行中…检索');
  // Start independent work together. Branches own their results; no late branch
  // may publish debug/injection state after this run has been superseded.
  const [knowledgeResult, lexicalResult, vectorResult] = await Promise.allSettled([
    knowledgeWanted ? searchKnowledge(database, files, queryVectors, knowledgeConfig, signal) : Promise.resolve(undefined),
    lexicalWanted ? (async () => {
      const user = [...chat].reverse().find(m => m.is_user && !m.extra?.bbs_omit);
      return searchBm25({ database, scope: selfScope!,
        get documents() {
          return leaves.map(l => {
            const { participants, mentioned, concepts, hooks, eventIds } = tagsFor(l.leafId, l.msgIndex);
            return { id: l.leafId, text: l.document, tags: { participants, mentioned, concepts, hooks, eventIds } };
          });
        },
        local: { people, queryPeople, pageRankEnabled: cfg.pageRankEnabled, events: safeEvents.map(c => ({ id: c.chain.id, title: c.meta.title })),
          context: cfg.localContextEnabled ? context : undefined,
          participantWeight: cfg.localParticipantWeight, eventWeight: cfg.rrfAssociationBoost },
        queries: [user ? cleanBody(user.mes) : '', ...queries], exclude, topK: cfg.bm25Candidates }, signal, canonicalView ? leafVersion + JSON.stringify([...memberEvents]) : undefined);
    })() : Promise.resolve(undefined),
    vectorWanted ? vecSearch(database, scopes, queryVectors, {
      topK: Math.max(1, cfg.rerankCandidates), excludeLeafIds: exclude, signal, focus,
    }) : Promise.resolve(undefined),
  ]);
  signal.throwIfAborted();
  if (!stillCurrent()) return;
  if (knowledgeWanted) {
    if (knowledgeResult.status === 'fulfilled' && knowledgeResult.value) {
      knowledgeText = knowledgeResult.value.text;
      knowledgeDebug.hits = knowledgeResult.value.hits; knowledgeDebug.status = knowledgeResult.value.status;
    } else if (knowledgeResult.status === 'rejected') {
      knowledgeFailed = true;
      knowledgeDebug.status = '检索失败'; recallDebug.detail += `${String(knowledgeResult.reason)}\n`;
    }
    recallDebug.knowledgeStatus = knowledgeFailed ? '检索失败' : knowledgeText ? '已命中' : '未命中';
  } else knowledgeDebug.status = recallDebug.knowledgeStatus;
  let summaryText = '', eventText = '';
  let ranked: RankedHit[] = [];
  let selected: ReturnType<typeof selectRecall> = [];
  let tiers = new Map<string, InjectedTier>();
  let neighbors: FocusNeighbor[] = [];
  let bm25Failed = false;
  const source = (hit: HybridHit) => sourceLabel(hit, selfScope);
  try {
    // 2) 后端检索:多路在范围内纯按 embedding 得分取前 rerankCandidates(后端 max 融合,不套阈值),排除窗口内叶子
    let bm25Results: HybridHit[] = [];
    if (lexicalWanted) {
      try {
        if (lexicalResult.status === 'rejected') throw lexicalResult.reason;
        const lexical = lexicalResult.value!;
        bm25Results = lexical.hits.flatMap(hit => {
          const leaf = localById.get(hit.id);
          return leaf ? [{ ...leaf, scope: selfScope!, similarity: null, queryIndex: -1, bm25Score: hit.score, localReasons: hit.reasons }] : [];
        });
        setRecallBm25(bm25Results, lexical.persistent ? '本地混合完成' : '本地内存检索', source);
      } catch (error) {
        signal.throwIfAborted();
        bm25Failed = true;
        setRecallBm25([], '本地混合失败', source);
        failSummary('本地检索失败', error);
      }
    }
    if (!stillCurrent()) return;
    let results: VecHit[] = [];
    if (vectorWanted) {
      if (vectorResult.status === 'fulfilled') {
        results = vectorResult.value!.results;
        if (vectorResult.value!.focusFailed) failSummary('重点检索失败');
      }
      else {
        const error = vectorResult.reason;
        signal.throwIfAborted();
        summaryReady = false;
        failSummary('embedding 检索失败', error);
        console.warn('[柏宝书] 摘要检索失败，继续其他召回路线', error);
      }
    }
    if (!stillCurrent()) return;
    results = results.flatMap(hit => {
      if (!dailyInstalled() && hit.document) return [hit];
      const leaf = localById.get(hit.leafId);
      return leaf && hit.scope === selfScope ? [{ ...hit, ...leaf }] : [];
    });
    setRecallEmbedding(
      results.map(h => ({
        leafId: h.leafId,
        similarity: h.similarity,
        queryIndex: h.queryIndex ?? -1,
        source: sourceLabel(h, selfScope),
        storyTime: compactTimeLabel((h.storyTime || '').trim()),
        preview: previewOf(h.document),
      })),
    );

    // 3) 融合与重排。补位顺序只在分档时使用，不改变重排输入。
    if (!stillCurrent()) return;
    const hybridEnabled = cfg.bm25Candidates > 0;
    results = results.map(tagHit);
    bm25Results = bm25Results.map(tagHit);
    // 摘要补位使用完整融合榜，不被送入 rerank 的候选上限截断。
    const fused = hybridEnabled ? fuseCandidates(results, bm25Results, results.length + bm25Results.length) : [];
    let candidates: HybridHit[] = hybridEnabled ? fused.slice(0, cfg.fusionCandidates) : results;
    if (focus && vectorResult.status === 'fulfilled' && vectorResult.value?.focusLeafIds?.length) {
      neighbors = focusNeighbors(vectorResult.value.focusLeafIds, localById, focus.scope, chat);
      if (neighbors.length) {
        const seen = new Set(candidates.filter(h => h.scope === focus.scope).map(h => h.leafId));
        const extra = [];
        for (const neighbor of neighbors) {
          neighbor.hit = tagHit(neighbor.hit);
          if (!seen.has(neighbor.hit.leafId)) extra.push(neighbor.hit);
        }
        candidates = candidates.concat(extra);
      }
    }
    const contextRanked = cfg.rrfCount > 0 && fused.length
      ? prioritizeRrf(fused, bm25Results, context, cfg,
        cfg.rrfContextEnabled && context?.participants.length ? personNames(people).resolve : undefined)
      : [];
    setRecallFusion(fused, candidates, contextRanked, source);
    if (candidates.length) setRecallStatus('进行中…重排');
    ranked = candidates.length ? await rerankCandidates(rerankQuery, candidates, signal,
      reason => { failSummary('rerank 失败', reason); }) : [];
    if (!stillCurrent()) return;

    // 4) 分档 + 上限(now = 故事内最新时间,作相对时间参照点,对齐历史摘要注入)
    selected = selectRecall(ranked, bm25Results, hybridEnabled ? results : ranked, cfg, contextRanked);
    ({ text: summaryText, tiers } = buildRecallText(selected, selfScope, now, neighbors));
  } catch (error) {
    signal.throwIfAborted();
    failSummary('处理失败', error);
    summaryText = eventText = ''; selected = []; ranked = []; tiers.clear();
  }
  if (!stillCurrent()) return;
  // Each route revalidates only its own evidence. Never discard a valid other route.
  if (knowledgeConfig.enabled && knowledgeStoreReady) {
    try {
      if (knowledgeFingerprint(await listKnowledgeMetadata(database)) !== fingerprint) throw new Error('知识库已改变');
    } catch (error) {
      signal.throwIfAborted(); knowledgeFailed = true; knowledgeText = ''; knowledgeDebug.hits = [];
      recallDebug.knowledgeStatus = '结果已失效'; recallDebug.detail += `${String(error)}\n`;
    }
  }
  // 在知识库核对后一次性复核档案。补摘若刚好在等待期间入库，同样走候选和事件核对。
  if (canonicalView && summaryText) {
    try {
      const lib = await activeLibrary();
      if (canonicalLib !== lib) throw new Error('档案已改变');
      if (!await current(lib, canonicalView)) {
        signal.throwIfAborted();
        if (prefix) throw new Error('前情档案已改变');
        const published = newerRecallProjection(lib, canonicalView);
        const latest = published?.view ?? await syncDaily();
        if (!stillCurrent()) return;
        if (latest.branch.id !== canonicalView.branch.id || leafFingerprint() !== leafVersion) throw new Error('摘要已改变');
        const projection = published?.events ?? syncedEventProjection(lib, latest) ?? await eventView(lib, latest);
        if (!sameRecallEvents(eventCards, relevantEvents(projection.cards), run.visibleSummaries))
          throw new Error('相关事件已改变');
        if (!await current(lib, latest)) throw new Error('档案已改变');
        canonicalView = latest;
      }
      if (lib !== await activeLibrary()) throw new Error('档案已改变');
      // 本轮只使用原来的事件位置和补充进展，新关联留到下一次检索。
      eventText = wrapEvents(eventCards, canonicalView, selected.map(s => s.hit.leafId), exclude, dailySettings);
    } catch (error) {
      signal.throwIfAborted(); failSummary('处理失败', error);
      summaryText = eventText = ''; selected = []; ranked = []; tiers.clear();
    }
  }
  if (!stillCurrent() || (prefix && !prefix.current())) return;
  const text = [summaryText, eventText, knowledgeText].filter(Boolean).join('\n\n');
  recallDebug.summaryStatus = summaryText ? (degraded.length ? '降级注入' : '已注入')
    : summaryFailure || (summaryWanted ? '未命中' : '无需召回');
  if (knowledgeText) recallDebug.knowledgeStatus = '已注入';
  knowledgeDebug.status = recallDebug.knowledgeStatus;
  const debugHits = [...ranked];
  const debugKeys = new Set(ranked.map(candidateKey));
  for (const { hit } of selected) if (!debugKeys.has(candidateKey(hit))) debugHits.push({ ...hit, rerankScore: null });
  for (const { hit } of neighbors) {
    if (tiers.get(hit.leafId) === 'neighbor' && !debugKeys.has(candidateKey(hit))) debugHits.push({ ...hit, rerankScore: null });
  }
  recordRerankDebug(debugHits, tiers, selfScope, selected);
  fn(RECALL_INJECT_KEY, text, IN_CHAT, recallInjectionDepth(), false, ROLE_SYSTEM, null);
  setRecallInjected(text);
  const failed = degraded.length > 0 || knowledgeFailed;
  run.result = { status: text ? (failed ? '降级召回' : '召回完成') : failed ? '召回失败' : '未命中',
    text, reason: failed ? degraded.join('、') || '知识库检索失败' : undefined };
  setRecallStatus(run.result.status);
  // 仅缓存成功结果。saveRecallCache 同步序列化快照，无需先对整个面板做一次 JSON 往返。
  if (cacheKey && !degraded.length && knowledgeStoreReady && !knowledgeFailed && !bm25Failed && !ranked.some(h => h.rerankFallback) &&
    (!summaryWanted || summaryReady)) saveRecallCache({ key: cacheKey, text, debug: recallDebug });
}

type InjectedTier = Exclude<RecallDebugRerankHit['tier'], 'drop'>;
interface FocusNeighbor { hit: HybridHit; anchors: string[] }

/** Only the immediately adjacent reply, optionally across one player message.
 * The eligible projection supplies the body and revision for the active branch. */
function focusNeighbors(
  anchors: string[],
  eligible: Map<string, ReturnType<typeof collectLeaves>[number]>, scope: string, chat: STMessage[],
): FocusNeighbor[] {
  const wanted = new Map<number, string[]>();
  for (const id of anchors.slice(0, 2)) {
    const floor = eligible.get(id)?.msgIndex;
    if (floor === undefined || !isAiFloor(chat[floor])) continue;
    for (const direction of [-1, 1]) {
      let next = floor + direction;
      const between = chat[next];
      if (between?.is_user && !between.extra?.bbs_omit && !between.extra?.type) next += direction;
      if (!isAiFloor(chat[next])) continue;
      const owners = wanted.get(next);
      if (owners) owners.push(id);
      else wanted.set(next, [id]);
    }
  }
  if (!wanted.size) return [];
  const neighbors: FocusNeighbor[] = [];
  for (const leaf of eligible.values()) {
    const owners = wanted.get(leaf.msgIndex);
    if (!owners) continue;
    neighbors.push({ anchors: owners, hit: {
      ...leaf, scope, similarity: null, queryIndex: -1, neighborOfFloor: eligible.get(owners[0])!.msgIndex,
    } });
    wanted.delete(leaf.msgIndex);
    if (!wanted.size) break;
  }
  return neighbors;
}

/** 把分档结果写入调试快照:按 leaf_id 去重(保留首条),tier 取 buildRecallText 标记,缺省 drop。 */
function recordRerankDebug(
  ranked: RankedHit[],
  tiers: Map<string, InjectedTier>,
  selfScope: string | null,
  selected: ReturnType<typeof selectRecall>,
): void {
  const labels = { full: '原文不可用', bm25: '本地混合', rrf: 'RRF', vector: '向量' };
  const selection = new Map(selected.map(({ hit, route }) => [candidateKey(hit), labels[route]]));
  const seen = new Set<string>();
  const hits: RecallDebugRerankHit[] = [];
  for (const h of ranked) {
    if (seen.has(h.leafId)) continue;
    seen.add(h.leafId);
    hits.push({
      leafId: h.leafId,
      rerankScore: h.rerankScore,
      rerankFallback: h.rerankFallback,
      similarity: h.similarity,
      tier: tiers.get(h.leafId) ?? 'drop',
      selectedBy: tiers.get(h.leafId) === 'brief' ? selection.get(candidateKey(h)) : undefined,
      source: sourceLabel(h, selfScope),
      storyTime: compactTimeLabel((h.storyTime || '').trim()),
      preview: previewOf(h.document),
    });
  }
  setRecallRerank(hits);
}

/**
 * 解析检索用的多条 query 向量 + rerank 用的 query 文本。
 * 每条 Q 独立向量化。重排时只把明确标记的重点 Q 与场景合用，与是否补邻楼无关。
 * 重写失败 / 无 query → 直接抛错,由 runVectorRecall 结束本次召回(不再降级为单 query)。
 */
async function resolveQueryVectors(
  signal: AbortSignal,
  chat: STMessage[],
  contextRequest: ReturnType<typeof queryContextRequest>,
): Promise<RewriteResult & { queryVectors: string[]; rerankQuery: string }> {
  setRecallStatus('进行中…Query 重写');
  const rewrite = await rewriteQuery(signal, chat, contextRequest);
  signal?.throwIfAborted();
  setRecallRewrite(rewrite);
  const { intent, queries, focusQueryIndex } = rewrite;
  if (!queries.length) throw new Error('查询重写未产出任何 query');
  // 检索向量:多条 Q(INTENT 偏长偏全文,留给 rerank,不进检索向量以免稀释)
  setRecallStatus('进行中…embedding');
  const vecs = await embedTexts(queries, signal);
  const queryVectors = vecs.map(v => encodeFloat32Base64(v));
  const focusQuery = focusQueryIndex === undefined ? undefined : queries[focusQueryIndex];
  const rerankQuery = focusQuery && intent && focusQuery !== intent
    ? `重点问题：${focusQuery}\n当前场景：${intent}`
    : intent || focusQuery || queries[0];
  return { ...rewrite, queryVectors, rerankQuery };
}

/** 对候选做 rerank;失败/未配置则用 embedding 相似度序降级。 */
async function rerankCandidates(query: string, hits: HybridHit[], signal?: AbortSignal,
  onFailure?: (reason: string) => void): Promise<RankedHit[]> {
  // rerank 渠道未配置 → 直接降级(embedTexts/resolveVectorModel 在 rerank 缺渠道时会抛错)
  try {
    // 全文精排:发楼层原文(mesFull,已含内嵌起止时间)给 rerank,语义比摘要更全;
    // 无原文(如种子叶子)退摘要 document,此时补 【故事时间】头给时间上下文。
    // (超长由 rerankDocuments 内部按 token 截断/分批)
    const docs = hits.map(h => {
      // mesFull 现存原文,发给 rerank 前过 cleanBody(剔除状态栏/思维链/自定义标签等,
      // 保留内嵌起止时间);老索引存的是已清洗文本,再洗幂等无副作用。
      const full = h.mesFull ? cleanBody(h.mesFull).trim() : '';
      if (full) return full;
      const body = (h.document || '').trim();
      const t = (h.storyTime || '').trim();
      return t ? `【${t}】\n${body}` : body;
    });
    const order = await rerankDocuments(query, docs, hits.length, signal);
    if (!order.length) throw new Error('rerank 返回为空');
    // order 是 {index, score} 降序;映射回 hit
    return order
      .filter(o => hits[o.index] && Number.isFinite(o.score))
      .map(o => ({ ...hits[o.index], rerankScore: o.score }));
  } catch (error) {
    signal?.throwIfAborted();
    onFailure?.(error instanceof Error ? error.message : String(error));
    // 降级:保持 embedding 序,rerankScore 复用 similarity
    // 保留原生向量回退；BM25 独有项没有余弦，不能借 BM25/RRF 分数升原文。
    return [...hits].sort((a, b) => (b.similarity ?? -Infinity) - (a.similarity ?? -Infinity))
      .map(h => ({ ...h, rerankScore: null, rerankFallback: true }));
  }
}

/**
 * 先按重排名次决定哪条原文可带邻楼，再按实际内容分组排序。保留入选顺序供事件与调试使用。
 * 返回文本及分档，供调试面板标记独立 BM25 补位和重排结果。
 */
function buildRecallText(
  selected: ReturnType<typeof selectRecall>,
  selfScope: string | null,
  now: string,
  neighbors: FocusNeighbor[],
): { text: string; tiers: Map<string, InjectedTier> } {
  const tiers = new Map<string, InjectedTier>();
  const picked = neighbors.length ? new Set(selected.map(s => s.hit.leafId)) : undefined;
  let attached = false;
  const chunks: { full: boolean; floor: number; text: string }[] = [];
  function add(hit: HybridHit, text: string, kind: InjectedTier) {
    const floor = hit.msgIndex != null && hit.msgIndex >= 0 ? hit.msgIndex : Number.MAX_SAFE_INTEGER;
    chunks.push({ full: kind === 'full', floor, text });
    tiers.set(hit.leafId, kind);
  }
  for (const { hit: h, tier } of selected) {
    const full = tier === 'full' && h.mesFull ? cleanBody(h.mesFull).trim() : '';
    const body = full || (h.document || '').trim();
    if (!body) continue;
    add(h, fmtChunk(h, body, !!full, selfScope, now), full ? 'full' : 'brief');
    if (full && picked && !attached && h.scope === selfScope && h.msgIndex != null) {
      for (const { hit, anchors } of neighbors) {
        if (!anchors.includes(h.leafId) || picked.has(hit.leafId) || hit.msgIndex == null) continue;
        const summary = hit.document.trim();
        if (!summary) continue;
        const note = fmtChunk(hit, summary, false, selfScope, now);
        add(hit, `（#${h.msgIndex} 的相邻摘要）${note}`, 'neighbor');
        attached = true;
      }
    }
  }
  if (!chunks.length) return { text: '', tiers };
  // 无楼号的条目放在各组末尾，同楼号或都无楼号时保留原顺序。
  chunks.sort((a, b) => Number(b.full) - Number(a.full) || a.floor - b.floor);
  // 首尾私密简报框定,避免主模型把召回回忆当成要复述/输出的模板
  return { text: `${MEMORY_BRIEFING_NOTE}\n[相关回忆]\n${chunks.map(c => c.text).join('\n\n')}\n${MEMORY_BRIEFING_END}`, tiers };
}

/**
 * 把索引时存的「未压缩起止段」格式化成展示用时间头:【(相对) 起 - 止】。
 *  - 压缩成区间显示(compactTimeLabel:删结束端重复日期);
 *  - 用结束时间相对「现在」(故事内最新时间 now)算相对前缀(对齐历史摘要的 inject.ts)。
 * 无时间 → 空串。
 */
function fmtStoryTimeHead(storyTime: string, now: string): string {
  const t = storyTime.trim();
  if (!t) return '';
  const shown = compactTimeLabel(t);
  const end = splitTimeLabel(t).end ?? '';
  const rel = relativeTimeLabel(end, now);
  return rel ? `【(${rel}) ${shown}】` : `【${shown}】`;
}

/**
 * 单条召回片段:行首加来源标记(本聊天「#5」/ 旧档),让主模型知道这段回忆出处;
 * body 未自带内嵌时间时再补一个故事时间头【(相对) 起 - 止】(若有)。
 */
function fmtChunk(h: HybridHit, body: string, bodyHasInlineTime: boolean, selfScope: string | null, now: string): string {
  const src = `[${sourceLabel(h, selfScope)}]`;
  if (h.tags?.public) body += `\n公开理由：${h.tags.public.reason}`;
  if (bodyHasInlineTime) {
    // 全文自身保留原始起止时间标签，但仍需在全文前补充相对时间，
    // 避免全文档与摘要档在时间感知上表现不一致。
    const end = splitTimeLabel((h.storyTime || '').trim()).end ?? '';
    const rel = relativeTimeLabel(end, now);
    return rel ? `${src}【${rel}】 ${body}` : `${src} ${body}`;
  }
  const head = fmtStoryTimeHead(h.storyTime || '', now);
  return head ? `${src}${head}${body}` : `${src} ${body}`;
}
