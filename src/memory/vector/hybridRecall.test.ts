import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as settings from '@/api/settings';
import * as context from '@/st/context';
import type { STContext, STMessage } from '@/st/context';
import * as engine from '../engine';
import * as indexing from './index';
import * as scope from './scope';
import * as store from './store';
import * as embed from './embed';
import * as rewrite from './rewrite';
import * as bm25 from './bm25';
import { LexicalIndex } from './bm25-index';
import { recallDebug } from './debug';
import { clearRecallInjection, runVectorRecall } from './recall';

const original = JSON.parse(JSON.stringify(settings.apiSettings.vector));
let chatId: string;
let inject: ReturnType<typeof vi.fn>;
let leaves: ReturnType<typeof indexing.collectLeaves>;
const finalText = () => String(inject.mock.calls.at(-1)?.[1] ?? '');
beforeEach(() => {
  chatId = 'A'; inject = vi.fn();
  const cache = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => cache.get(k) ?? null,
    setItem: (k: string, v: string) => cache.set(k, v), removeItem: (k: string) => cache.delete(k) });
  settings.apiSettings.vector.enabled = true; settings.apiSettings.vector.knowledge.enabled = false;
  Object.assign(settings.apiSettings.vector.recall, { minAiFloors: 0, rerankCandidates: 4, bm25Candidates: 5,
    fusionCandidates: 1, bm25Count: 2, rrfCount: 0, finalRecallCount: 4, fullTextCount: 1, embeddingThreshold: 0.8, rerankThreshold: 0.9 });
  vi.spyOn(settings, 'engineActiveHere').mockReturnValue(true);
  vi.spyOn(scope, 'currentVectorDb').mockReturnValue(crypto.randomUUID());
  vi.spyOn(scope, 'currentChatId').mockImplementation(() => chatId);
  vi.spyOn(scope, 'currentChatScope').mockImplementation(() => `chat:${chatId}`);
  vi.spyOn(scope, 'recallScopes').mockImplementation(() => [`chat:${chatId}`]);
  vi.spyOn(scope, 'currentBundleHashes').mockReturnValue([]);
  const chat = [{ is_user: false, mes: '旧剧情' }, { is_user: true, mes: 'XJ42' }] as STMessage[];
  vi.spyOn(context, 'getContext').mockReturnValue({ chat, setExtensionPrompt: inject } as unknown as STContext);
  vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(1);
  leaves = ['A', 'B', 'C', 'D'].map((id, i) => ({ leafId: id, docHash: id, payloadHash: id,
    document: `${id} 摘要 XJ42`, mesFull: `${id} 原文`, storyTime: '', msgIndex: i }));
  vi.spyOn(indexing, 'collectLeaves').mockImplementation(() => leaves.map(l => ({ ...l })));
  vi.spyOn(indexing, 'ensureRecallIndex').mockResolvedValue(undefined);
  vi.spyOn(embed, 'embedTexts').mockImplementation(async texts => texts.map(() => new Float32Array([1, 0])));
  vi.spyOn(rewrite, 'rewriteQuery').mockResolvedValue({ intent: '回忆徽章', queries: ['徽章'] });
  vi.spyOn(store, 'vecSearch').mockResolvedValue({ results: leaves.filter(l => ['A', 'D'].includes(l.leafId)).map(l => ({
    ...l, scope: 'chat:A', similarity: 0.85, queryIndex: 0,
  })) });
  vi.spyOn(embed, 'rerankDocuments').mockResolvedValue([{ index: 0, score: 0.95 }]);
  const local = new LexicalIndex();
  vi.spyOn(bm25, 'searchBm25').mockImplementation(req => local.search(req));
  clearRecallInjection(); inject.mockClear();
});
afterEach(() => { Object.assign(settings.apiSettings.vector, JSON.parse(JSON.stringify(original))); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('真实 BM25 候选 A 升原文，独立榜 B/C 补齐，D 向量补位；原始 User 精确词保留', async () => {
  await runVectorRecall();
  expect(embed.rerankDocuments).toHaveBeenCalledWith('回忆徽章', ['A 原文'], 1, expect.any(AbortSignal));
  expect(finalText()).toContain('A 原文'); expect(finalText()).not.toContain('A 摘要');
  for (const id of ['B', 'C', 'D']) expect(finalText()).toContain(`${id} 摘要`);
  expect(finalText()).not.toContain('B 原文'); expect(recallDebug.bm25).toHaveLength(4);
  expect(recallDebug.bm25[0]).toMatchObject({ leafId: 'A', reasons: ['BM25 分词'] });
  expect(recallDebug.fusion[0]).toMatchObject({ leafId: 'A', vectorRank: 1, localRank: 1 });
  expect(recallDebug.rerank.find(h => h.leafId === 'B')?.selectedBy).toBe('本地混合');
  expect(recallDebug.rerank.find(h => h.leafId === 'D')?.selectedBy).toBe('向量');
  await runVectorRecall(); expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(1);
  expect(recallDebug.fusion[0]).toMatchObject({ vectorRank: 1, localRank: 1 });
});

it('PageRank 在本地榜内补位，沿用双路 RRF，不额外请求模型；切换后缓存失效', async () => {
  const chat = context.getContext()!.chat;
  chat.unshift({ is_user: false, mes: '前情' } as STMessage);
  vi.mocked(engine.resolveKeepStart).mockReturnValue(2);
  for (const [i, id] of ['A', 'B'].entries()) {
    chat[i].is_system = true;
    chat[i].extra = { bbs_hidden: true, bbs_leaf: { id, text: id + ' 摘要', delta: {}, v: 1, createdAt: 1,
      tags: { version: 1, hooks: ['密封函'], planIds: [], eventIds: [] } } };
  }
  for (const l of leaves.slice(1)) l.document = l.leafId + ' 摘要';
  await runVectorRecall();
  expect(recallDebug.bm25.map(h => h.leafId)).toEqual(['A', 'B']);
  expect(recallDebug.bm25[1].reasons).toEqual([expect.stringContaining('PageRank')]);
  expect(recallDebug.rerankCount).toBe(1);
  expect(recallDebug.fusion.slice(0, recallDebug.rerankCount)).toMatchObject([{ leafId: 'A', vectorRank: 1, localRank: 1, score: 2 / 61 }]);
  expect(recallDebug.fusion.slice(1).map(h => h.leafId)).toEqual(['D', 'B']);
  expect(recallDebug.fusion.every(h => !h.summaryRank)).toBe(true);
  expect(finalText()).toContain('B 摘要'); expect(finalText()).not.toContain('B 原文');
  await runVectorRecall();
  for (const fn of [bm25.searchBm25, embed.embedTexts, embed.rerankDocuments, rewrite.rewriteQuery])
    expect(fn).toHaveBeenCalledOnce();
  settings.apiSettings.vector.recall.pageRankEnabled = false;
  await runVectorRecall();
  expect(bm25.searchBm25).toHaveBeenCalledTimes(2);
  expect(recallDebug.bm25.map(h => h.leafId)).toEqual(['A']);
  expect(finalText()).not.toContain('B 摘要');
});

it('RRF 独立摘要可越过重排截断，修改额度使缓存失效，关闭 BM25 不走 RRF', async () => {
  settings.apiSettings.vector.recall.bm25Count = 0;
  vi.mocked(store.vecSearch).mockResolvedValue({ results: [] });
  await runVectorRecall();
  expect(finalText()).not.toContain('B 摘要');
  settings.apiSettings.vector.recall.rrfCount = 1;
  await runVectorRecall();
  expect(finalText()).toContain('A 原文');
  expect(finalText()).toContain('B 摘要');
  expect(finalText()).not.toContain('C 摘要');
  expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(2);
  settings.apiSettings.vector.recall.bm25Candidates = 0;
  await runVectorRecall();
  expect(finalText()).not.toContain('B 摘要');
});

it('BM25 独有候选可以经 rerank 升原文，不要求 embedding 达标', async () => {
  vi.mocked(store.vecSearch).mockResolvedValue({ results: [] });
  await runVectorRecall();
  expect(finalText()).toContain('A 原文'); expect(finalText()).not.toContain('A 摘要');
  expect(finalText()).toContain('B 摘要'); expect(finalText()).toContain('C 摘要');
});

it.each([true, false])('同场开关=%s 时检索人物独立匹配提及，不混进向量查询或在场名单', async enabled => {
  settings.apiSettings.vector.recall.localContextEnabled = enabled;
  const chat = context.getContext()!.chat;
  chat[0].is_system = true;
  chat[0].extra = { bbs_hidden: true, bbs_leaf: { id: 'C', text: 'C 摘要', delta: {}, v: 1, createdAt: 1,
    tags: { version: 1, participants: ['乙'], mentioned: ['凌'], planIds: [], eventIds: [] } } };
  chat[1].mes = '凌晨三点';
  leaves.find(l => l.leafId === 'C')!.msgIndex = 0;
  vi.mocked(rewrite.rewriteQuery).mockResolvedValue({ intent: '回忆', queries: ['徽章'], queryPeople: ['凌'],
    ...(enabled ? { context: { participants: ['甲'], eventIds: [], planIds: [] } } : {}) });
  await runVectorRecall();
  expect(recallDebug.bm25).toMatchObject([{ leafId: 'C', reasons: ['提及 凌'] }]);
  expect(recallDebug.queryPeople).toEqual(['凌']);
  expect(recallDebug.context?.participants).toEqual(enabled ? ['甲'] : undefined);
  expect(vi.mocked(embed.embedTexts).mock.calls[0][0]).toEqual(['徽章']);
  expect(vi.mocked(bm25.searchBm25).mock.calls[0][0].queries).toEqual(['凌晨三点', '徽章']);
  await runVectorRecall();
  expect(rewrite.rewriteQuery).toHaveBeenCalledOnce();
  expect(bm25.searchBm25).toHaveBeenCalledOnce();
  expect(recallDebug.queryPeople).toEqual(['凌']);
});

it('当前人物进入本地榜，双路共同命中仍先送重排，同一条摘要只占一个名额', async () => {
  Object.assign(settings.apiSettings.vector.recall, { bm25Count: 1, rrfCount: 1, rrfContextEnabled: true,
    rrfBm25Exemption: 0, rrfOtherEmbeddingThreshold: .99, rrfAssociationBoost: .15 });
  const chat = context.getContext()!.chat;
  chat[0].is_system = true;
  chat[0].extra = { bbs_hidden: true, bbs_leaf: { id: 'C', text: 'C 摘要', delta: {}, v: 1, createdAt: 1,
    tags: { version: 1, participants: ['甲'], planIds: [], eventIds: [] } } };
  leaves.find(l => l.leafId === 'C')!.msgIndex = 0;
  vi.mocked(rewrite.rewriteQuery).mockResolvedValue({ intent: '回忆徽章', queries: ['徽章'],
    context: { participants: ['甲'], planIds: [], eventIds: [] } });
  await runVectorRecall();
  expect(embed.rerankDocuments).toHaveBeenCalledWith('回忆徽章', ['A 原文'], 1, expect.any(AbortSignal));
  expect(recallDebug.bm25[0].leafId).toBe('C');
  expect(recallDebug.fusion.find(h => h.summaryRank === 1)).toMatchObject({ leafId: 'C', summaryReason: '在场人物' });
  expect(finalText()).toContain('A 原文');
  expect(finalText().match(/C 摘要/g)).toHaveLength(1);
  expect(finalText()).toContain('D 摘要');
  expect(finalText()).not.toContain('B 摘要');
});

it('rerank 失败保留原生向量回退，BM25 独有项不借分升原文，仍按自身榜补位', async () => {
  settings.apiSettings.vector.recall.fusionCandidates = 5;
  settings.apiSettings.vector.recall.rerankThreshold = 0.8;
  vi.mocked(embed.rerankDocuments).mockRejectedValue(new Error('rerank unavailable'));
  await runVectorRecall();
  expect(finalText()).toContain('A 原文'); expect(finalText()).toContain('B 摘要');
  expect(finalText()).not.toContain('B 原文'); expect(finalText()).toContain('C 摘要');
});

it('关闭 BM25 保留原生向量候选路线；BM25 故障不阻断向量注入', async () => {
  settings.apiSettings.vector.recall.bm25Candidates = 0;
  await runVectorRecall(); expect(bm25.searchBm25).not.toHaveBeenCalled();
  expect(embed.rerankDocuments).toHaveBeenCalledWith('回忆徽章', ['A 原文', 'D 原文'], 2, expect.any(AbortSignal));
  settings.apiSettings.vector.recall.bm25Candidates = 5;
  vi.mocked(bm25.searchBm25).mockRejectedValue(new Error('worker blocked'));
  await runVectorRecall(); expect(finalText()).toContain('A 原文');
  expect(recallDebug.bm25Status).toContain('失败');
});

it('删除/改摘要使缓存失效并重建候选；重排途中编辑或切聊天不放行旧结果', async () => {
  await runVectorRecall(); expect(finalText()).toContain('B 摘要');
  leaves = leaves.filter(l => l.leafId !== 'B');
  await runVectorRecall(); expect(finalText()).not.toContain('B 摘要'); expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(2);
  settings.apiSettings.vector.recall.finalRecallCount = 5;
  vi.mocked(embed.rerankDocuments).mockImplementationOnce(async () => {
    leaves[0].payloadHash = 'edited'; leaves[0].mesFull = '编辑后的原文';
    return [{ index: 0, score: 0.99 }];
  });
  await runVectorRecall(); expect(finalText()).toBe('');
  expect(recallDebug.status).toContain('召回失败');
  vi.mocked(bm25.searchBm25).mockImplementationOnce(async () => { chatId = 'B'; return { hits: [], persistent: true }; });
  await runVectorRecall(); expect(finalText()).toBe('');
  expect(recallDebug.status).toContain('召回失败');
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it('重复进入同一轮召回时等待已有请求，不提前放行生成', async () => {
  const pending = deferred<Float32Array[]>();
  vi.mocked(embed.embedTexts).mockReturnValueOnce(pending.promise);
  const first = runVectorRecall();
  await vi.waitFor(() => expect(embed.embedTexts).toHaveBeenCalledTimes(1));
  expect(recallDebug.status).toContain('embedding');
  let released = false;
  const second = runVectorRecall().then(() => { released = true; });
  await Promise.resolve(); await Promise.resolve();
  expect(released).toBe(false);
  pending.resolve([new Float32Array([1, 0])]);
  await Promise.all([first, second]);
  expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(1);
  expect(recallDebug.status).toBe('召回完成');
});

it('embedding 超时结束为失败，下一轮可以再次召回', async () => {
  vi.mocked(embed.embedTexts).mockRejectedValueOnce(new Error('embedding超时(>10s)'));
  await runVectorRecall();
  expect(recallDebug.status).toBe('召回失败：embedding');
  expect(recallDebug.detail).toContain('embedding超时');
  expect(finalText()).toBe('');
  await runVectorRecall();
  expect(recallDebug.status).toBe('召回完成');
  expect(finalText()).toContain('A 原文');
});

it('rerank 超时有明确降级结果，不缓存失败，下一轮重新请求', async () => {
  vi.mocked(embed.rerankDocuments).mockRejectedValueOnce(new Error('rerank超时(>20s)'));
  await runVectorRecall();
  expect(recallDebug.status).toBe('降级召回');
  expect(recallDebug.detail).toContain('rerank超时');
  await runVectorRecall();
  expect(embed.rerankDocuments).toHaveBeenCalledTimes(2);
  expect(recallDebug.status).toBe('召回完成');
});

it.each(['resolve', 'reject'] as const)('取消后立即释放锁，旧重排迟到 %s 不覆盖下一轮', async end => {
  const pending = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(pending.promise);
  const first = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledTimes(1));
  const oldSignal = vi.mocked(embed.rerankDocuments).mock.calls[0][3]!;
  clearRecallInjection();
  await first;
  expect(oldSignal.aborted).toBe(true);
  expect(recallDebug.status).toContain('召回失败');
  await runVectorRecall();
  const completed = JSON.stringify(recallDebug);
  const calls = inject.mock.calls.length;
  if (end === 'resolve') pending.resolve([{ index: 0, score: 1 }]);
  else pending.reject(new Error('old request failed'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(JSON.stringify(recallDebug)).toBe(completed);
  expect(inject).toHaveBeenCalledTimes(calls);
});

it('新一轮输入会替换悬挂的旧任务，不被旧锁跳过', async () => {
  const pending = deferred<Float32Array[]>();
  vi.mocked(embed.embedTexts).mockReturnValueOnce(pending.promise);
  const first = runVectorRecall();
  await vi.waitFor(() => expect(embed.embedTexts).toHaveBeenCalledTimes(1));
  context.getContext()!.chat.push({ is_user: true, mes: '新的输入' } as STMessage);
  await runVectorRecall();
  await first;
  expect(embed.embedTexts).toHaveBeenCalledTimes(2);
  expect(recallDebug.status).toBe('召回完成');
  pending.resolve([new Float32Array([1, 0])]);
});

it('写入宿主注入槽异常也释放锁，下一轮仍能召回', async () => {
  inject.mockImplementationOnce(() => { throw new Error('prompt unavailable'); });
  await runVectorRecall();
  expect(recallDebug.status).toContain('召回失败');
  expect(recallDebug.detail).toContain('prompt unavailable');
  await runVectorRecall();
  expect(finalText()).toContain('A 原文');
  expect(recallDebug.status).toBe('召回完成');
});

it('索引维护失败向调用方报错，释放索引锁后可重新补齐', async () => {
  vi.spyOn(store, 'vecReconcile').mockRejectedValueOnce(new Error('index unavailable'))
    .mockResolvedValue({ deleted: 0, missing: [], stalePayload: [] });
  await expect(indexing.syncVectorIndex()).rejects.toThrow('index unavailable');
  await expect(indexing.syncVectorIndex()).resolves.toEqual({ embedded: 0, payloadUpdated: 0 });
});

it('独立切换本地场景加分和 RRF 补位，只有前者改变候选排序与重排输入', async () => {
  const cfg = settings.apiSettings.vector.recall;
  Object.assign(cfg, { bm25Count: 0, rrfCount: 1, localContextEnabled: false, rrfContextEnabled: true,
    rrfBm25Exemption: 0, rrfOtherEmbeddingThreshold: .99, fullTextCount: 0, finalRecallCount: 1 });
  const chat = context.getContext()!.chat;
  chat[0].is_system = true;
  chat[0].extra = { bbs_hidden: true, bbs_leaf: { id: 'C', text: 'C 摘要', delta: {}, v: 1, createdAt: 1,
    tags: { version: 1, participants: ['甲'], planIds: [], eventIds: ['E'] } } };
  leaves[2].msgIndex = 0;
  vi.mocked(rewrite.rewriteQuery).mockResolvedValue({ intent: '旧事', queries: ['徽章'],
    context: { participants: ['甲'], planIds: [], eventIds: ['E'] } });
  vi.mocked(store.vecSearch).mockResolvedValue({ results: [] });
  await runVectorRecall();
  expect(vi.mocked(bm25.searchBm25).mock.calls[0][0].local?.context).toBeUndefined();
  expect(recallDebug.bm25[0].leafId).toBe('A');
  expect(recallDebug.fusion[0].leafId).toBe('A');
  expect(finalText()).toContain('C 摘要');
  expect(recallDebug.rerankCount).toBe(1);
  expect(recallDebug.fusion[2]).toMatchObject({ leafId: 'C', fusionRank: 3, summaryRank: 1, summaryReason: '在场人物' });
  cfg.rrfContextEnabled = false;
  await runVectorRecall();
  expect(recallDebug.fusion[0].leafId).toBe('A');
  expect(finalText()).toContain('A 摘要');
  cfg.localContextEnabled = true;
  cfg.rrfAssociationBoost = 0;
  await runVectorRecall();
  expect(recallDebug.fusion[0].leafId).toBe('C');
  expect(recallDebug.fusion[0]).toMatchObject({ summaryRank: 1, summaryReason: '未启用' });
  expect(recallDebug.bm25[0].reasons).toContain('同场 甲');
  expect(recallDebug.bm25[0].reasons).not.toContain('同事件 E');
  cfg.localParticipantWeight = 0;
  await runVectorRecall();
  expect(recallDebug.fusion[0].leafId).toBe('A');
  cfg.rrfAssociationBoost = .15;
  await runVectorRecall();
  expect(recallDebug.bm25[0].reasons).toContain('同事件 E');
  expect(recallDebug.bm25[0].reasons).not.toContain('同场 甲');
  expect(vi.mocked(embed.rerankDocuments).mock.calls.map(c => c[1][0])).toEqual(['A 原文', 'A 原文', 'C 原文', 'A 原文', 'C 原文']);
});

it.each([
  ['INTENT: 现场\nQ*: 旧事\nQ: 旁支', '重点问题：旧事\n当前场景：现场'],
  ['INTENT: 现场\nQ: 旧事\nQ: 旁支', '现场'],
  ['INTENT: 现场\nQ*: 旧事\nQ*: 旁支', '现场'],
  ['Q: 旁支\nQ*: 旧事', '旧事'],
  ['Q: 旁支\nQ: 旧事', '旁支'],
])('重排只附带明确的重点问题，不依赖是否补邻楼，缓存不重复请求 %s', async (raw, expected) => {
  const parsed = rewrite.parseResponse(raw);
  vi.mocked(rewrite.rewriteQuery).mockResolvedValue(parsed);
  settings.apiSettings.vector.recall.fullTextCount = 0;
  await runVectorRecall();
  const rows = JSON.stringify(recallDebug.fusion);
  await runVectorRecall();
  expect(vi.mocked(embed.rerankDocuments).mock.calls.map(c => c[0])).toEqual([expected]);
  expect(vi.mocked(embed.embedTexts).mock.calls[0][0]).toEqual(parsed.queries);
  expect(recallDebug.status).toBe('复用缓存');
  expect(recallDebug.rerankCount).toBe(1);
  expect(JSON.stringify(recallDebug.fusion)).toBe(rows);
});

it('先按名额和得分选取，注入时原文与摘要分别按楼号数值升序排列', async () => {
  Object.assign(settings.apiSettings.vector.recall, { fusionCandidates: 4, fullTextCount: 2, bm25Count: 2 });
  const ordered = [12, 3, 10, 0];
  leaves.forEach((l, i) => { l.msgIndex = ordered[i]; });
  vi.mocked(store.vecSearch).mockResolvedValue({ results: [] });
  vi.mocked(embed.rerankDocuments).mockResolvedValue([{ index: 0, score: .99 }, { index: 1, score: .98 }]);
  await runVectorRecall();
  expect(recallDebug.rerank.map(h => h.leafId)).toEqual(['A', 'B', 'C', 'D']);
  expect(finalText().match(/\[#\d+\] [A-D] (?:原文|摘要)/g)).toEqual(['[#3] B 原文', '[#12] A 原文', '[#0] D 摘要', '[#10] C 摘要']);
  expect(recallDebug.injectedText).toBe(finalText());
});

it('重排上限为零仍显示完整融合榜和补位名次，全部未送重排', async () => {
  Object.assign(settings.apiSettings.vector.recall, { fusionCandidates: 0, rrfCount: 1 });
  await runVectorRecall();
  expect(embed.rerankDocuments).not.toHaveBeenCalled();
  expect(recallDebug.rerankCount).toBe(0);
  expect(recallDebug.fusion.map(h => h.summaryRank)).toEqual([1, 2, 3, 4]);
  expect(finalText()).toContain('A 摘要');
});

it('分批重排的请求体都带同一个重点 Q 和场景，不给候选文档拼接查询', async () => {
  settings.apiSettings.vector.recall.bm25Candidates = 0;
  vi.mocked(rewrite.rewriteQuery).mockResolvedValue(rewrite.parseResponse('INTENT: 交接\nQ: 旁支\nQ*: 当时的回答'));
  const docs = ['甲', '乙'].map(s => s.repeat(8000));
  vi.mocked(store.vecSearch).mockResolvedValue({ results: docs.map((mesFull, i) => ({
    ...leaves[i], mesFull, scope: 'chat:A', similarity: .88, queryIndex: 0,
  })) });
  vi.mocked(embed.rerankDocuments).mockRestore();
  vi.spyOn(settings, 'resolveVectorModel').mockReturnValue({ url: 'https://synthetic.invalid', key: '', model: 'test', timeoutSec: 10, retries: 0 });
  const requests: { query: string; documents: string[] }[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(init.body as string));
    return Response.json({ results: [{ index: 0, relevance_score: .95 }] });
  });
  await runVectorRecall();
  expect(requests).toEqual(docs.map(doc => ({ model: 'test', query: '重点问题：当时的回答\n当前场景：交接', documents: [doc], top_n: 1 })));
});

it('没有可用楼号的旧档保留相对顺序，放在同组有楼号的条目之后', async () => {
  Object.assign(settings.apiSettings.vector.recall, { bm25Candidates: 0, fullTextCount: 4 });
  vi.mocked(store.vecSearch).mockResolvedValue({ results: [null, 10, 3, -1].map((msgIndex, i) => ({
    ...leaves[i], msgIndex, scope: msgIndex === null || msgIndex < 0 ? 'bundle:old' : 'chat:A', similarity: .95, queryIndex: 0,
  })) });
  vi.mocked(embed.rerankDocuments).mockResolvedValue(leaves.map((_, index) => ({ index, score: .99 - index * .01 })));
  await runVectorRecall();
  expect(finalText().match(/[A-D] 原文/g)).toEqual(['C 原文', 'B 原文', 'A 原文', 'D 原文']);
});
