import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { nextTick } from 'vue';
import { prepareGeneration } from '@/memory/generation';
import * as recallScope from '@/memory/vector/scope';
import { refreshInjection } from '@/memory/inject';
import { deleteLeafAt, editLeafAt, editLeafTags } from '@/memory/apply';
import { eventView, editEvent } from './events';
import * as api from '@/api/settings';
import * as client from '@/api/client';
import * as host from '@/st/context';
import type { STContext, STMessage } from '@/st/context';
import * as engine from '@/memory/engine';
import { memory, recomputeDerived, flushLeavesNow } from '@/memory/store';
import { createEmptyMemory } from '@/memory/types';
import * as indexing from '@/memory/vector/index';
import * as vector from '@/memory/vector/store';
import * as embed from '@/memory/vector/embed';
import * as rewrite from '@/memory/vector/rewrite';
import * as lexical from '@/memory/vector/bm25';
import { clearRecallInjection, runVectorRecall } from '@/memory/vector/recall';
import { recallDebug } from '@/memory/vector/debug';
import { RECALL_CACHE_STORAGE_KEY } from '@/memory/vector/cache';
import { settings as dailySettings } from './jobs';
import { Library, activateLibrary, freshLibraryName } from './db';
import * as bridge from './bridge';
import { bindDaily, syncDaily, scheduleDaily, canonicalLeaves, dailyState, hostVersion, recallHostVersion, invalidateDaily } from './bridge';

const original = JSON.parse(JSON.stringify(api.apiSettings));
const message = (user: boolean, text: string): STMessage => ({ name: user ? 'User' : 'Character', is_user: user, is_system: false, mes: text, extra: {} });
let ctx: STContext, lib: Library, dispose: (() => void) | undefined, chatId: string;
const pendingCleanup: (() => void)[] = [];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  pendingCleanup.push(() => resolve(undefined as T));
  return { promise, resolve };
}
beforeEach(async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  Object.assign(memory, createEmptyMemory()); chatId = 'synthetic';
  ctx = { chat: [message(true, '旧问题'), message(false, '旧剧情'), message(true, '第一轮提问')],
    name1: 'User', name2: 'Character', chatMetadata: {}, characterId: 0, characters: [{ avatar: 'synthetic.png' }],
    getCurrentChatId: () => chatId, getRequestHeaders: () => ({ 'Content-Type': 'application/json' }), saveChat: vi.fn().mockResolvedValue(undefined),
    saveMetadata: vi.fn().mockResolvedValue(undefined), saveMetadataDebounced: vi.fn(),
    eventTypes: {}, eventSource: { on: vi.fn(), off: vi.fn() }, setExtensionPrompt: vi.fn(),
  } as unknown as STContext;
  ctx.chat[0].is_system = true; ctx.chat[0].extra = { bbs_hidden: true };
  ctx.chat[1].is_system = true;
  ctx.chat[1].extra = { bbs_hidden: true, bbs_leaf: { id: 'old-leaf', text: '旧摘要', delta: { time: '2040-01-01 10:00', location: '合成庭院' }, createdAt: 1, v: 1 } };
  vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
  vi.spyOn(host, 'getContext').mockImplementation(() => ({ ...ctx })); // 宿主可每次返回新的 context 包装。
  Object.assign(api.apiSettings, { autoSummaryEnabled: true, autoHideEnabled: false, summaryOnlyMode: false });
  api.apiSettings.vector.enabled = true; api.apiSettings.vector.knowledge.enabled = false;
  Object.assign(api.apiSettings.vector.recall, { minAiFloors: 0, bm25Candidates: 20, rerankCandidates: 20,
    fusionCandidates: 20, rrfCount: 1, bm25Count: 1, fullTextCount: 1, finalRecallCount: 3,
    embeddingThreshold: .8, rerankThreshold: .9, rrfContextEnabled: true });
  vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
  vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
  vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
  vi.spyOn(host, 'getCheckWorldInfo').mockResolvedValue(null);
  vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(2);
  vi.spyOn(indexing, 'ensureRecallIndex').mockResolvedValue(undefined);
  vi.spyOn(indexing, 'scheduleVectorIndex').mockImplementation(() => {});
  vi.spyOn(embed, 'embedTexts').mockResolvedValue([new Float32Array([1, 0])]);
  vi.spyOn(embed, 'rerankDocuments').mockResolvedValue([{ index: 0, score: .99 }]);
  vi.spyOn(rewrite, 'rewriteQuery').mockResolvedValue({ intent: '回忆', queries: ['旧剧情'],
    context: { participants: ['甲'], planIds: [], eventIds: [] } });
  vi.spyOn(vector, 'vecSearch').mockImplementation(async (_db, scopes) => ({ results: canonicalLeaves().map(l => ({
    ...l, scope: scopes[0], similarity: .95, queryIndex: 0,
  })) }));
  vi.spyOn(lexical, 'searchBm25').mockImplementation(async () => ({ persistent: false,
    hits: canonicalLeaves().map(l => ({ id: l.leafId, score: 10 })) }));
  lib = await Library.open(freshLibraryName()); await activateLibrary(lib);
  dispose = bindDaily();
  const view = await syncDaily();
  await editEvent(lib, view, null, { title: '持续约定', status: 'open', keywords: [] },
    { memory: view.memories[0].id, active: true, kind: 'progress' });
  recomputeDerived(); await nextTick(); await syncDaily();
});
afterEach(async () => {
  clearRecallInjection();
  pendingCleanup.splice(0).forEach(release => release());
  await engine.currentAutoSummaryPromise(); await engine.currentSummaryPromise();
  flushLeavesNow(); dispose?.(); lib.close();
  Object.assign(api.apiSettings, original); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
const injected = () => vi.mocked(ctx.setExtensionPrompt!).mock.calls.filter(c => c[0] === 'mnemosyne_vector_recall').at(-1)?.[1];

const promptText = (key: string) => vi.mocked(ctx.setExtensionPrompt!).mock.calls.filter(c => c[0] === key).at(-1)?.[1];
function expectBaseInjection() {
  expect(promptText('mnemosyne_memory_history')).toContain('旧摘要');
  expect(promptText('mnemosyne_memory_state')).toContain('持续约定');
  expect(promptText('mnemosyne_memory_state')).toContain('合成庭院');
}
async function startSecondSummary() {
  ctx.chat.push(message(false, '第一轮新回复'), message(true, '第二轮提问')); scheduleDaily();
  const pending = deferred<string>();
  const sender = vi.spyOn(client, 'requestViaMainApi').mockReturnValueOnce(pending.promise);
  const summary = engine.maybeSummarizePrevAi(false);
  await vi.waitFor(() => expect(sender).toHaveBeenCalledOnce());
  return { pending, summary };
}
const summaryResult = JSON.stringify({ summary: '第一轮新摘要',
  vars: [{ op: 'set', path: '合成标记', value: '已记录' }] });

test.each([false, true])('连续两轮：可见近期补摘与重排并行（自动隐藏=%s）', async hide => {
  api.apiSettings.autoHideEnabled = hide;
  api.apiSettings.keepRecent = 1;
  await runVectorRecall(); expect(recallDebug.status).toBe('召回完成');
  const { pending, summary } = await startSecondSummary();
  const rank = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(rank.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledTimes(2));
  expect(recallDebug.fusion.length).toBeGreaterThan(0);
  const before = hostVersion(), recallVersion = recallHostVersion();
  pending.resolve(summaryResult); await summary; await nextTick();
  expect(ctx.chat[3].extra?.bbs_leaf?.text).toBe('第一轮新摘要');
  expect(ctx.chat[3].mes).toContain('bbs_vars');
  expect(hostVersion()).not.toBe(before);
  expect(recallHostVersion()).toBe(recallVersion);
  expect(recallDebug.status).toContain('进行中…重排');
  expectBaseInjection(); // 归档尚在排队时也不能清掉基础槽。
  await syncDaily();
  expect(canonicalLeaves()).toHaveLength(2);
  rank.resolve([{ index: 0, score: .99 }]); await recall;
  expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(2);
  expect(recallDebug.status).toBe('召回完成');
  expect(recallDebug.fusion.some(h => h.summaryRank === 1)).toBe(true);
  expect(recallDebug.rerank.length).toBeGreaterThan(0);
  expect(injected()).toContain('旧剧情');
  expect(injected()).not.toContain('第一轮新摘要');
  expect(injected()).not.toContain('第一轮新回复');
  expectBaseInjection();
});

function watchWarnings() {
  const warning = vi.fn();
  vi.stubGlobal('window', { ...window, toastr: { warning } });
  return warning;
}

async function holdRerank() {
  const rank = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(rank.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(recallDebug.status).toBe('进行中…重排'));
  return { recall, finish: () => rank.resolve([{ index: 0, score: .99 }]) };
}

// #1 已隐藏，#3 即将移出窗口，#5 是刚刚收到的 AI 回复。
async function movingWindow(keepRecent = 1) {
  vi.mocked(engine.resolveKeepStart).mockRestore();
  Object.assign(api.apiSettings, { keepRecent, autoHideEnabled: true });
  const previous = message(false, '即将移出的旧回复');
  previous.extra = { bbs_leaf: { id: 'previous', text: '即将移出的摘要', createdAt: 2, v: 1, delta: {} } };
  ctx.chat.push(previous, message(true, '本轮问题'));
  ctx.executeSlashCommandsWithOptions = vi.fn(async (command: string) => {
    const [a, b] = command.split(' ')[1].split('-').map(Number);
    for (let i = a; i <= (b ?? a); i++) ctx.chat[i].is_system = true;
  });
  return startSecondSummary();
}

test.each(['Query', '重排'] as const)('%s 期间首次补摘，待召回结束只同步一次隐藏窗口', async stage => {
  const warning = watchWarnings();
  const { pending, summary } = await movingWindow();
  const gate = deferred<void>();
  if (stage === 'Query') vi.mocked(rewrite.rewriteQuery).mockImplementationOnce(async () => {
    await gate.promise; return { intent: '回忆', queries: ['旧剧情'] };
  });
  else vi.mocked(embed.rerankDocuments).mockImplementationOnce(async () => {
    await gate.promise; return [{ index: 0, score: .99 }];
  });
  const recall = prepareGeneration(vi.fn(), 'normal');
  await vi.waitFor(() => expect(recallDebug.status).toContain('进行中…' + stage));
  pending.resolve(summaryResult); await summary; await nextTick();
  expect(ctx.chat[5].extra?.bbs_leaf?.text).toBe('第一轮新摘要');
  expect(ctx.chat[3].is_system).toBe(false);
  await engine.syncHiddenNow();
  expect(ctx.executeSlashCommandsWithOptions).not.toHaveBeenCalled();
  gate.resolve(); await recall;
  expect(recallDebug.status).toBe('召回完成');
  expect(injected()).toContain('旧剧情');
  expect(injected()).not.toContain('即将移出');
  expect(ctx.chat[3].is_system).toBe(true);
  expect(ctx.executeSlashCommandsWithOptions).toHaveBeenCalledOnce();
  expect(embed.rerankDocuments).toHaveBeenCalledOnce();
  expect(rewrite.rewriteQuery).toHaveBeenCalledOnce();
  expect(warning).not.toHaveBeenCalled();
});

test('保留数为零时同时追加事件和移出窗口，复用新归档且本轮只注入旧事件', async () => {
  const warning = watchWarnings();
  const id = (await lib.all('event_chains'))[0].id;
  const { pending, summary } = await movingWindow(0);
  const { recall, finish } = await holdRerank();
  pending.resolve(JSON.stringify({ summary: '刚加入的进展', tags: { eventIds: [id] } }));
  await summary; await nextTick(); await syncDaily();
  const sync = vi.spyOn(bridge, 'syncDaily');
  finish(); await recall;
  expect(sync).not.toHaveBeenCalled();
  expect(recallDebug.status).toBe('召回完成');
  expect(injected()).toContain('位置 1/1');
  expect(injected()).not.toContain('刚加入的进展');
  expect(ctx.chat[5].is_system).toBe(true);
  expect(ctx.executeSlashCommandsWithOptions).toHaveBeenCalledOnce();
  expect(warning).not.toHaveBeenCalled();
});

test.each(['失败', '切聊天'] as const)('召回%s后只在原聊天执行待处理的隐藏', async mode => {
  const warning = watchWarnings();
  const { pending, summary } = await movingWindow();
  const gate = deferred<Float32Array[]>();
  vi.mocked(embed.embedTexts).mockReturnValueOnce(gate.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.embedTexts).toHaveBeenCalledOnce());
  pending.resolve(summaryResult); await summary;
  expect(ctx.executeSlashCommandsWithOptions).not.toHaveBeenCalled();
  if (mode === '切聊天') { chatId = 'other'; scheduleDaily(); }
  gate.resolve([]); await recall;
  expect(ctx.executeSlashCommandsWithOptions).toHaveBeenCalledTimes(mode === '切聊天' ? 0 : 1);
  expect(warning).not.toHaveBeenCalled();
});

test.each(['正常', '改标题', '手动移除'] as const)('可见摘要自动加入相关事件后，旧事件%s', async mode => {
  const warning = watchWarnings();
  const id = (await lib.all('event_chains'))[0].id;
  const { pending, summary } = await startSecondSummary();
  const { recall, finish } = await holdRerank();
  pending.resolve(JSON.stringify({ summary: '新楼不应进入本轮召回', tags: { eventIds: [id] } }));
  await summary; await nextTick();
  const view = await syncDaily();
  const card = (await eventView(lib, view)).cards[0];
  expect(card.members).toHaveLength(2);
  if (mode === '改标题') await editEvent(lib, view, id, { ...card.meta, title: '修改过的事件' });
  if (mode === '手动移除') await editEvent(lib, view, id, card.meta,
    { memory: card.members[1].memory, active: false, kind: 'progress' });
  finish(); await recall;
  if (mode === '正常') {
    expect(recallDebug.status).toBe('召回完成');
    expect(injected()).toContain('旧剧情');
    expect(injected()).toContain('持续约定');
    expect(injected()).toContain('位置 1/1');
    expect(injected()).not.toContain('新楼不应进入本轮召回');
    expect(rewrite.rewriteQuery).toHaveBeenCalledOnce();
    expect(embed.rerankDocuments).toHaveBeenCalledOnce();
  } else {
    expect(recallDebug.detail).toContain('相关事件已改变');
    expect(injected()).toBe('');
  }
  expect(warning).not.toHaveBeenCalled();
});

test.each(['重新生成', '编辑', '删除', '批量'] as const)('%s摘要打断重排，只发一次 TT 顶部警告', async action => {
  const warning = watchWarnings();
  if (action === '批量') {
    ctx.chat.push(message(false, '未摘一'), message(true, '提问二'), message(false, '未摘二'), message(true, '提问三'));
    scheduleDaily(); await syncDaily();
  }
  const { recall, finish } = await holdRerank();
  expect(deleteLeafAt(20)).toBe(false);
  expect(warning).not.toHaveBeenCalled();
  if (action === '重新生成') {
    vi.spyOn(client, 'requestViaMainApi').mockResolvedValue(summaryResult);
    expect(await engine.regenerateFloor(1)).toBe(true);
  } else if (action === '批量') {
    vi.spyOn(client, 'requestViaMainApi').mockResolvedValue(JSON.stringify({ floors: [{ summary: '第一条' }, { summary: '第二条' }] }));
    expect((await engine.batchBackfill()).done).toBe(2);
  } else if (action === '编辑') expect(editLeafAt(1, '更正摘要', '', '')).toBe(true);
  else expect(deleteLeafAt(1)).toBe(true);
  await nextTick(); finish(); await recall;
  expect(warning).toHaveBeenCalledOnce();
  expect(warning.mock.calls[0][0]).toContain(action);
  expect(warning.mock.calls[0][0]).toContain('召回');
  expect(recallDebug.status).toBe('召回失败：已取消');
  expect(recallDebug.detail).toContain('阶段：重排');
  expect(injected()).toBe('');
  scheduleDaily(); await nextTick();
  expect(warning).toHaveBeenCalledOnce();
});

test('保存相同标签不打断召回，重摘请求在召回结束后才写入也不误报', async () => {
  const warning = watchWarnings();
  const tags = { version: 1 as const, planIds: [], eventIds: [], participants: ['甲'] };
  editLeafTags(1, 'old-leaf', tags); await nextTick(); await syncDaily();
  const { recall, finish } = await holdRerank();
  editLeafTags(1, 'old-leaf', tags);
  const pending = deferred<string>();
  const sender = vi.spyOn(client, 'requestViaMainApi').mockReturnValueOnce(pending.promise);
  const regen = engine.regenerateFloor(1);
  await vi.waitFor(() => expect(sender).toHaveBeenCalledOnce());
  finish(); await recall;
  expect(recallDebug.status).toBe('召回完成');
  pending.resolve(summaryResult); expect(await regen).toBe(true);
  expect(warning).not.toHaveBeenCalled();
});

test('召回完成后再编辑、删除摘要不报中断', async () => {
  const warning = watchWarnings();
  await runVectorRecall();
  editLeafAt(1, '已修订', '', ''); deleteLeafAt(1); await nextTick();
  expect(warning).not.toHaveBeenCalled();
});

test('召回先完成时，不等后台补摘；补摘及归档随后完成也保留三处注入', async () => {
  await runVectorRecall();
  const { pending, summary } = await startSecondSummary();
  await runVectorRecall();
  expect(ctx.chat[3].extra?.bbs_leaf).toBeUndefined();
  expect(recallDebug.status).toBe('召回完成');
  const recalled = injected(); expect(recalled).toContain('旧剧情');
  pending.resolve(summaryResult); await summary; await nextTick();
  expect(injected()).toBe(recalled); expectBaseInjection();
  await syncDaily();
  expect(injected()).toBe(recalled); expectBaseInjection();
});

test.each(['embedding', 'abort'] as const)('召回 %s 失败与可见补摘交错，只清向量槽；下一轮能再召回', async failure => {
  const { pending, summary } = await startSecondSummary();
  const vectors = deferred<Float32Array[]>();
  vi.mocked(embed.embedTexts).mockReturnValueOnce(vectors.promise);
  const controller = new AbortController();
  const recall = runVectorRecall(controller.signal);
  await vi.waitFor(() => expect(embed.embedTexts).toHaveBeenCalledOnce());
  pending.resolve(summaryResult); await summary; await nextTick();
  if (failure === 'abort') controller.abort();
  else vectors.resolve([]);
  await recall;
  expect(recallDebug.status).toContain('召回失败'); expect(injected()).toBe('');
  expectBaseInjection();
  await syncDaily(); await runVectorRecall();
  expect(recallDebug.status).toBe('召回完成'); expectBaseInjection();
});

test('RRF 已有候选时，无内容变化的派生刷新不取消重排', async () => {
  const pending = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(pending.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledOnce());
  expect(recallDebug.fusion.length).toBeGreaterThan(0);
  const version = hostVersion(), generation = dailyState.generation;
  recomputeDerived(); await nextTick(); scheduleDaily();
  expect(hostVersion()).toBe(version);
  expect(dailyState.generation).toBe(generation);
  expect(recallDebug.status).toContain('进行中…重排');
  pending.resolve([{ index: 0, score: .99 }]); await recall;
  expect(recallDebug.status).toBe('召回完成');
});

test.each([1, 3])('重排期间真实编辑 #%s 正文依然取消，并保留取消时所处阶段', async floor => {
  if (floor === 3) {
    ctx.chat.push(message(false, '近期可见回复'), message(true, '新的提问')); scheduleDaily(); await syncDaily();
  }
  const pending = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(pending.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledOnce());
  ctx.chat[floor].mes = '人工编辑后的剧情'; scheduleDaily(); await recall;
  expect(recallDebug.detail).toContain('正文或摘要已更新');
  expect(recallDebug.detail).toContain('阶段：重排');
  expect(injected()).toBe('');
  pending.resolve([{ index: 0, score: 1 }]); await nextTick();
  expect(injected()).toBe('');
});

test.each(['visibility', 'event'] as const)('重排期间 %s 实际改变，即使宿主正文未变也丢弃旧结果', async change => {
  const rank = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(rank.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledOnce());
  if (change === 'visibility') ctx.chat[1].is_system = false;
  else await editEvent(lib, await syncDaily(), (await lib.all('event_chains'))[0].id,
    { title: '旧事件已被改动', status: 'open', keywords: [] });
  rank.resolve([{ index: 0, score: .99 }]); await recall;
  expect(recallDebug.status).toContain('召回失败'); expect(injected()).toBe('');
});

test('与旧候选无关的事件更新不取消本轮召回', async () => {
  const rank = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(rank.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledOnce());
  await editEvent(lib, await syncDaily(), null, { title: '无关事件', status: 'open', keywords: [] });
  rank.resolve([{ index: 0, score: .99 }]); await recall;
  expect(recallDebug.status).toBe('召回完成'); expect(injected()).toContain('旧剧情');
});

test.each(['chat', 'input'] as const)('后台摘要并行时 %s 改变，旧召回仍取消', async change => {
  const { pending, summary } = await startSecondSummary();
  const rank = deferred<embed.RerankResult[]>();
  vi.mocked(embed.rerankDocuments).mockReturnValueOnce(rank.promise);
  const recall = runVectorRecall();
  await vi.waitFor(() => expect(embed.rerankDocuments).toHaveBeenCalledOnce());
  if (change === 'chat') chatId = 'other';
  else ctx.chat.push(message(true, '另一个新输入'));
  scheduleDaily(); await recall;
  expect(recallDebug.status).toContain('召回失败'); expect(injected()).toBe('');
  pending.resolve(summaryResult); rank.resolve([{ index: 0, score: 1 }]);
  await summary; await nextTick(); expect(injected()).toBe('');
});

test('新输入归档失败不撤销未变的历史；显式权限/档案失效仍立即撤销', async () => {
  expectBaseInjection();
  ctx.chat.push(message(false, '新回复'), message(true, '新提问')); scheduleDaily();
  expectBaseInjection();
  vi.mocked(ctx.saveChat).mockRejectedValueOnce(new Error('合成存储失败'));
  await expect(syncDaily()).rejects.toThrow('合成存储失败');
  refreshInjection(); expectBaseInjection();
  invalidateDaily('权限或档案已改变');
  expect(promptText('mnemosyne_memory_history')).toBe('');
  expect(promptText('mnemosyne_memory_state')).not.toContain('持续约定');
});

test('同轮回答追加、swipe 与删除后重新生成复用召回，真实保留窗口不随末尾回答移动', async () => {
  vi.mocked(engine.resolveKeepStart).mockRestore();
  api.apiSettings.keepRecent = 1; api.apiSettings.autoHideEnabled = true;
  ctx.chat.push(message(false, '上一轮可见回复'), message(true, '本轮输入'));
  scheduleDaily(); await syncDaily();
  await runVectorRecall();
  const recalled = injected(); expect(recalled).toContain('旧剧情');
  const firstQueries = [...recallDebug.queries];
  expect(localStorage.getItem(RECALL_CACHE_STORAGE_KEY)).toContain('hybrid-v13');
  const reply = message(false, '待替换回答 A <bbs_end>2099-01-01 12:00</bbs_end>');
  reply.extra!.bbs_leaf = { id: 'tail-leaf', text: '本轮回答摘要', delta: {}, v: 1, createdAt: 2, swipe: 0 };
  ctx.chat.push(reply); scheduleDaily();
  await runVectorRecall();
  reply.mes = '待替换回答 B'; reply.swipe_id = 1; scheduleDaily();
  vi.spyOn(vector, 'vecReconcile').mockResolvedValue({ deleted: 1, missing: [], stalePayload: [] });
  await indexing.syncVectorIndex(); // 后台清理旧 swipe 的索引，不能清掉这轮的召回。
  expect(vector.vecReconcile).toHaveBeenCalledOnce();
  await runVectorRecall();
  ctx.chat.pop(); scheduleDaily();
  await runVectorRecall();
  expect(injected()).toBe(recalled);
  expect(recallDebug.status).toContain('复用缓存');
  expect(recallDebug.queries).toEqual(firstQueries);
  for (const call of [rewrite.rewriteQuery, embed.embedTexts, vector.vecSearch, lexical.searchBm25, embed.rerankDocuments, indexing.ensureRecallIndex])
    expect(call).toHaveBeenCalledTimes(1);
  expect(vi.mocked(rewrite.rewriteQuery).mock.calls[0][1]?.at(-1)?.mes).toBe('本轮输入');
});

test('实际 Query 请求在无缓存的重 roll 中也不带待替换回答', async () => {
  vi.mocked(rewrite.rewriteQuery).mockRestore();
  vi.spyOn(api, 'resolveVectorModel').mockReturnValue({ url: 'https://example.test', key: '', model: 'synthetic', timeoutSec: 1, retries: 0 });
  const sender = vi.spyOn(embed, 'fetchWithTimeoutRetry').mockResolvedValue(new Response(JSON.stringify({
    choices: [{ message: { content: 'INTENT: 回忆\nQ: 旧剧情' } }],
  }), { status: 200 }));
  ctx.chat.push(message(false, '不应发送的待替换回答')); scheduleDaily();
  await runVectorRecall();
  const request = String(sender.mock.calls[0][1]?.body);
  expect(request).toContain('第一轮提问');
  expect(request).not.toContain('不应发送的待替换回答');
  expect(recallDebug.status).toBe('召回完成');
});

test.each(['new-input', 'edit-input', 'old-body', 'old-summary', 'delete-summary', 'tags', 'visibility', 'settings', 'event', 'policy', 'chat'] as const)(
  '缓存命中后 %s 变化仍失效，无法确认绑定时不发送旧内容', async change => {
    await runVectorRecall();
    const policy = dailySettings.totalChars;
    try {
      if (change === 'new-input') ctx.chat.push(message(false, '已完成回复'), message(true, '下一轮'));
      if (change === 'edit-input') ctx.chat[2].mes += '补充要求';
      if (change === 'old-body') ctx.chat[1].mes += '更正';
      if (change === 'old-summary') ctx.chat[1].extra!.bbs_leaf!.text += '新的摘要';
      if (change === 'delete-summary') delete ctx.chat[1].extra!.bbs_leaf;
      if (change === 'tags') ctx.chat[1].extra!.bbs_leaf!.tags = { version: 1, participants: ['新人物'], planIds: [], eventIds: [] };
      if (change === 'visibility') ctx.chat[1].is_system = false;
      if (change === 'settings') api.apiSettings.vector.recall.embeddingThreshold = .81;
      if (change === 'event') await editEvent(lib, await syncDaily(), (await lib.all('event_chains'))[0].id,
        { title: '修改后的约定', status: 'open', keywords: [] });
      if (change === 'policy') dailySettings.totalChars++;
      if (change === 'chat') chatId = '另一个聊天';
      scheduleDaily(); await runVectorRecall();
      expect(recallDebug.status).not.toContain('复用缓存');
      expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(change === 'chat' ? 1 : 2);
      if (change === 'chat') expect(injected()).toBe('');
      if (change === 'visibility') expect(injected()).not.toContain('旧剧情');
      if (change === 'old-body') expect(injected()).not.toContain('[#1]');
      if (change === 'delete-summary') expect(injected()).not.toContain('旧剧情');
      if (change === 'event') expect(injected()).toContain('修改后的约定');
    } finally { dailySettings.totalChars = policy; }
  },
);

test('失败重排不缓存，下一次重 roll 仍重新请求，成功后才复用', async () => {
  vi.mocked(embed.rerankDocuments).mockRejectedValueOnce(new Error('合成重排超时'));
  await runVectorRecall();
  expect(localStorage.getItem(RECALL_CACHE_STORAGE_KEY)).toBeNull();
  expect(recallDebug.status).toContain('降级');
  await runVectorRecall(); await runVectorRecall();
  expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(2);
  expect(recallDebug.status).toContain('复用缓存');
});

test('缓存存在但档案权限/绑定校验失败时不复用旧文本', async () => {
  await runVectorRecall();
  expect(injected()).toContain('旧剧情');
  ctx.chatMetadata.mnemosyne_binding_v1 = { scope: '不匹配的绑定', branch: '不存在' };
  invalidateDaily('档案绑定改变');
  await runVectorRecall();
  expect(injected()).toBe('');
  expect(recallDebug.status).not.toContain('复用缓存');
});

test.each(['bodyStartTag', 'bodyEndTag'] as const)('正文边界 %s 改动使同轮召回缓存失效', async key => {
  await runVectorRecall(); await runVectorRecall();
  expect(recallDebug.status).toContain('复用缓存');
  api.apiSettings[key] = key === 'bodyStartTag' ? 'globalTime' : 'endTime';
  await runVectorRecall();
  expect(recallDebug.status).not.toContain('复用缓存');
  expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(2);
});


test.each(['off', 'active', 'no-db', 'no-scope'] as const)('生成前基础注入不依赖向量状态：%s', async mode => {
  api.apiSettings.vector.enabled = mode !== 'off';
  if (mode === 'no-db') vi.spyOn(recallScope, 'currentVectorDb').mockReturnValue(null);
  if (mode === 'no-scope') vi.spyOn(recallScope, 'recallScopes').mockReturnValue([]);
  // 同一轮的 normal / swipe / regenerate 都经过实际生成准备入口。
  const reply = message(false, '本轮回答');
  ctx.chat.push(reply); scheduleDaily(); await syncDaily();
  expectBaseInjection();
  const abort = vi.fn();
  for (const type of ['swipe', 'regenerate', 'normal']) {
    if (type === 'swipe') { reply.mes = '...'; reply.swipe_id = 1; }
    else if (type === 'regenerate') ctx.chat.pop();
    else ctx.chat.push(message(true, '下一轮输入'));
    scheduleDaily();
    if (type !== 'normal') {
      expect(promptText('mnemosyne_memory_history')).toBe('');
      expect(promptText('mnemosyne_memory_state')).toContain('合成庭院');
    }
    await prepareGeneration(abort, type);
    expectBaseInjection();
  }
  expect(abort).not.toHaveBeenCalled();
  if (mode !== 'active') expect(embed.embedTexts).not.toHaveBeenCalled();
});

test('生成前归档失败不复用 swipe 已撤销的摘要，暂停正文', async () => {
  api.apiSettings.vector.enabled = false;
  ctx.chat.push(message(false, '本轮回答')); scheduleDaily(); await syncDaily();
  ctx.chat.at(-1)!.mes = '新的 swipe'; ctx.chat.at(-1)!.swipe_id = 1; scheduleDaily();
  // 真实 syncDaily 读取失败，而不是 mock 掉权限检查。
  vi.spyOn(lib, 'get').mockRejectedValueOnce(new Error('合成归档读取失败'));
  const abort = vi.fn(), warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await prepareGeneration(abort, 'swipe');
  expect(warning).toHaveBeenCalled();
  expect(abort).toHaveBeenCalledWith(true);
  expect(promptText('mnemosyne_memory_history')).toBe('');
  expect(promptText('mnemosyne_memory_state')).toContain('合成庭院');
});

test('archived body text stays out of live guard keys and the persistent recall digest', async () => {
  const prefix = 'synthetic-archived-prefix-'.repeat(800);
  ctx.chat[2].mes = prefix;
  scheduleDaily(); await syncDaily();
  const encode = vi.spyOn(TextEncoder.prototype, 'encode');
  await runVectorRecall();
  expect(injected()).toContain('旧剧情');
  await runVectorRecall();
  expect(recallDebug.status).toContain('复用缓存');
  expect(hostVersion()).not.toContain(prefix);
  expect(recallHostVersion()).not.toContain(prefix);
  expect(encode.mock.calls.some(([text]) => text?.includes(prefix))).toBe(false);
  const before = hostVersion();
  ctx.chat[2].mes = 'X' + prefix.slice(1);
  expect(hostVersion()).not.toBe(before);
});

test.each(['normal', 'regenerate'])('%s 仅摘要召回时 Query 失败，暂停正文并保留前情、事件、状态和时间提示', async type => {
  vi.mocked(rewrite.rewriteQuery).mockRejectedValueOnce(new Error('合成 Query 超时'));
  const abort = vi.fn();
  await prepareGeneration(abort, type);
  expect(rewrite.rewriteQuery).toHaveBeenCalledOnce();
  expect(recallDebug.status).toContain('召回失败：Query');
  expect(injected()).toBe('');
  expectBaseInjection();
  expect(promptText('mnemosyne_time_tag')).toBeTruthy();
  expect(abort).toHaveBeenCalledWith(true);
});
