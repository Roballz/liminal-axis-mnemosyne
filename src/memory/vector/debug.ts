import type { RecallContext } from '../contextTags';
import type { ContextHit } from './contextRecall';
import type { RewriteResult } from './rewrite';
/**
 * 向量召回调试快照(全局,reactive)。
 *
 * 只为「设置 → 向量记忆 → 上次召回详情」面板服务:把上一次召回各阶段的中间结果
 * 留一份在内存里供 UI 订阅。纯调试观测,不参与召回逻辑,失败/降级也照样记录(写明 status)。
 * 全局单例(非按聊天):只关心「最近一次」,切聊天后下一次召回自然覆盖。
 */

import { markRaw, reactive } from 'vue';
import { candidateKey, type HybridHit } from './hybrid';

/** Embedding 检索命中(后端 max 融合后) */
export interface RecallDebugEmbedHit {
  leafId: string;
  similarity: number;
  /** 来源 Q 下标(后端回传);-1 = 未知(旧后端未回传) */
  queryIndex: number;
  /** 来源标记:本聊天命中为楼层号「#5」,bundle 快照为「旧档」 */
  source: string;
  storyTime: string;
  preview: string;
}

/** Rerank 候选及其分档结果 */
export interface RecallDebugRerankHit {
  leafId: string;
  rerankScore: number | null;
  rerankFallback?: boolean;
  selectedBy?: string;
  similarity: number | null;
  /** 分档:full=发全文,brief=发摘要,neighbor=随附邻楼摘要,drop=两档都不达标被丢弃 */
  tier: 'full' | 'brief' | 'neighbor' | 'drop';
  /** 来源标记:本聊天命中为楼层号「#5」,bundle 快照为「旧档」 */
  source: string;
  storyTime: string;
  preview: string;
}

export interface RecallDebugFusionHit {
  leafId: string;
  source: string;
  preview: string;
  score: number | null;
  fusionRank?: number;
  vectorRank?: number;
  localRank?: number;
  neighborOfFloor?: number;
  summaryRank?: number;
  summaryReason?: string;
}

export interface RecallDebug {
  context?: RecallContext;
  /** 记录时刻(Date.now);0 = 尚无记录 */
  at: number;
  /** 状态文案:'召回完成' | '进行中…' | '未召回:…' | '失败:…' */
  status: string;
  summaryStatus?: string;
  knowledgeStatus?: string;
  /** Raw diagnostic, kept separate from short status labels. */
  detail?: string;
  /** 查询重写的场景意图 */
  intent: string;
  /** 查询重写产出的多条检索 query */
  queries: string[];
  queryPeople?: string[];
  focusQueryIndex?: number;
  embedding: RecallDebugEmbedHit[];
  bm25: { leafId: string; source: string; score: number; reasons: string[]; preview: string }[];
  bm25Status: string;
  /** 前 rerankCount 条为实际重排输入（含邻楼），其余按融合名次排列。 */
  rerankCount: number;
  fusion: RecallDebugFusionHit[];
  rerank: RecallDebugRerankHit[];
  /** 最终注入主对话的文本(空 = 本回合未注入) */
  injectedText: string;
}

function empty(): RecallDebug {
  return { focusQueryIndex: undefined, queryPeople: undefined, context: undefined, rerankCount: 0, at: 0, status: '', summaryStatus: '', knowledgeStatus: '', detail: '', intent: '', queries: [], embedding: [], bm25: [], bm25Status: '本地混合未启用', fusion: [], rerank: [], injectedText: '' };
}

/** 全局召回调试快照。UI 直接订阅;recall.ts 在各阶段写入。 */
export const recallDebug = reactive<RecallDebug>(empty());

/** 摘要预览:取摘要文本截断,供面板单行展示(去换行,限长)。 */
export function previewOf(text: string | null | undefined, max = 80): string {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 开一次新召回:清空各阶段、置「进行中」。在 runVectorRecall 进入有效路径后调用。 */
export function resetRecallDebug(): void {
  Object.assign(recallDebug, empty(), { at: Date.now(), status: '进行中…' });
}

/** 仅更新状态文案(各早退路径写明原因,如「未召回:Query 重写未配置」)。 */
export function setRecallStatus(status: string): void {
  recallDebug.status = status;
  if (!recallDebug.at) recallDebug.at = Date.now();
}

export function setRecallRewrite({ intent, queries, queryPeople, focusQueryIndex, context }: RewriteResult): void {
  recallDebug.context = context;
  recallDebug.focusQueryIndex = focusQueryIndex;
  recallDebug.queryPeople = queryPeople?.slice();
  recallDebug.intent = intent;
  recallDebug.queries = [...queries];
}

export function setRecallEmbedding(hits: RecallDebugEmbedHit[]): void {
  recallDebug.embedding = hits;
}

export function setRecallRerank(hits: RecallDebugRerankHit[]): void {
  recallDebug.rerank = hits;
}

export function setRecallBm25(hits: HybridHit[], status: string, source: (hit: HybridHit) => string): void {
  recallDebug.bm25 = hits.map(h => ({ leafId: h.leafId, source: source(h), reasons: h.localReasons ?? [], score: h.bm25Score!, preview: previewOf(h.document) }));
  recallDebug.bm25Status = status;
}

/** 每条摘要只存一张卡。额外送入的邻楼也可能在融合截断线以下，须按来源和叶子合并。 */
export function setRecallFusion(
  fused: HybridHit[], candidates: HybridHit[], summaries: ContextHit[], source: (hit: HybridHit) => string,
): void {
  const card = (h: HybridHit): RecallDebugFusionHit => ({
    leafId: h.leafId, source: source(h), preview: previewOf(h.document),
    vectorRank: h.vectorRank, localRank: h.localRank, score: h.rrfScore ?? null,
  });
  const remaining = new Map<string, RecallDebugFusionHit>();
  fused.forEach((hit, i) => {
    const row = card(hit);
    row.fusionRank = i + 1;
    remaining.set(candidateKey(hit), row);
  });
  summaries.forEach((hit, i) => {
    const row = remaining.get(candidateKey(hit));
    if (row) {
      row.summaryRank = i + 1;
      row.summaryReason = hit.contextReason;
    }
  });
  const rows = candidates.map(hit => {
    const key = candidateKey(hit);
    const row = remaining.get(key) ?? card(hit);
    remaining.delete(key);
    row.neighborOfFloor = hit.neighborOfFloor;
    return row;
  });
  recallDebug.rerankCount = rows.length;
  rows.push(...remaining.values());
  // 只整体替换列表，不让 Vue 在缓存序列化或展开时逐条代理卡片。
  recallDebug.fusion = markRaw(rows);
}

export function setRecallInjected(text: string): void {
  recallDebug.injectedText = text;
}

/** 把缓存的调试快照还原到面板。 */
export function restoreRecallDebug(snap: RecallDebug): void {
  Object.assign(recallDebug, empty(), snap, { fusion: markRaw(snap.fusion ?? []) });
}
