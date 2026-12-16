import 'fake-indexeddb/auto';
import { bindPromptCheck, generationPauses, clearGenerationPauses, exportGenerationPauses } from '@/memory/generation-diagnostics';
import * as indexing from '@/memory/vector/index';
import * as lexical from '@/memory/vector/bm25';
import * as vector from '@/memory/vector/store';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { apiSettings } from '@/api/settings';
import { prepareGeneration } from '@/memory/generation';
import { currentVectorDb, recallScopes } from '@/memory/vector/scope';
import { recallDebug } from '@/memory/vector/debug';
import * as bridge from './bridge';
import { buildHistoryInjectionText, refreshInjection } from '@/memory/inject';
import { memory } from '@/memory/store';
import { addSummary } from '@/memory/apply';
import { createEmptyMemory } from '@/memory/types';
import type { STContext, STMessage } from '@/st/context';
import { Library, activateLibrary, freshLibraryName } from './db';
import { bindDaily, syncDaily, dailyState, canonicalLeaves, preparePromptHistory, summaryAllowed, invalidateDaily } from './bridge';
import { capture, statuses, confirmRecoveredSummaries } from './canonical';
import * as canonical from './canonical';
import { exportLibrary } from './migration';
import { editEvent } from './events';
import { applyRows, newTable, saveTable } from './tables';
import { row, type TableDef, type MemoryRevision, type Review, type Branch } from './model';
import { REPLY_FINALITY_KEY } from './reply-finality';
import * as engine from '@/memory/engine';
import * as embedding from '@/memory/vector/embed';
import * as knowledge from '@/memory/vector/knowledge';

let lib: Library, ctx: STContext, dispose: (() => void) | undefined;
let emit: (key: string, ...args: any[]) => Promise<void>;
const settings = JSON.parse(JSON.stringify(apiSettings));
const message = (user: boolean, text: string): STMessage => ({ name: user ? 'User' : 'Character', is_user: user, is_system: false, mes: text, extra: {} });
const leaf = (id: string, text: string) => ({ id, text, delta: {}, createdAt: 1, v: 1 as const, swipe: 0 });
const injected = () => vi.mocked(ctx.setExtensionPrompt!).mock.calls.filter(c => c[0] === 'mnemosyne_memory_history').at(-1)?.[1] ?? '';
beforeEach(async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
    // Any accidental network operation is a test failure; no paid model/server is used.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    Object.assign(memory, createEmptyMemory());
    apiSettings.enabled = true; apiSettings.autoSummaryEnabled = false; apiSettings.vector.enabled = false;
    apiSettings.vector.knowledge.enabled = false; apiSettings.vector.recall.minAiFloors = 100;
    ctx = { chat: [message(true, '合成问题'), message(false, '合成答复'), message(true, '下一问'), message(false, '上一版末楼正文')],
        chatMetadata: {}, characters: [{ name: '合成角色', avatar: 'synthetic.png' }], characterId: 0,
        getCurrentChatId: () => 'synthetic', saveChat: vi.fn().mockResolvedValue(undefined), saveMetadata: vi.fn().mockResolvedValue(undefined),
        setExtensionPrompt: vi.fn() } as unknown as STContext;
    ctx.chat[1].extra!.bbs_leaf = leaf('history', '未受影响的历史摘要');
    ctx.chat[1].is_system = true; ctx.chat[1].extra!.bbs_hidden = true;
    ctx.chat[3].swipe_id = 0; ctx.chat[3].swipes = [ctx.chat[3].mes];
    const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
    const keys = ['GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED', 'CHARACTER_MESSAGE_RENDERED', 'STREAM_TOKEN_RECEIVED',
        'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'MESSAGE_SENT', 'MESSAGE_DELETED', 'CHAT_CHANGED'];
    ctx.eventTypes = Object.fromEntries(keys.map(key => [key, key])) as any;
    ctx.eventSource = { on: (key, fn) => handlers.set(key, [...(handlers.get(key) ?? []), fn]), off: () => {} };
    emit = async (key, ...args) => { for (const callback of handlers.get(key) ?? []) await callback(...args); };
    vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
    lib = await Library.open(freshLibraryName()); await activateLibrary(lib); dispose = bindDaily();
});
afterEach(() => { dispose?.(); lib.close(); Object.assign(apiSettings, JSON.parse(JSON.stringify(settings))); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function start(type = 'swipe') {
    // TT 007abf7: swipe slot advances before MESSAGE_SWIPED, then GENERATION_STARTED.
    if (type === 'swipe') { const tail = ctx.chat.length - 1; ctx.chat[tail].swipe_id = 1; await emit('MESSAGE_SWIPED', tail); }
    if (type === 'regenerate') ctx.chat.pop();
    await emit('GENERATION_STARTED', type);
}

/** Keep the real Query prompt builder/transport boundary; replace only external
 * model/index IO so an archival failure can still exercise the knowledge route. */
function queryRequest(windowStart: number) {
    apiSettings.vector.enabled = true;
    Object.assign(apiSettings.vector.knowledge, { enabled: true, count: 1, threshold: 0, maxChars: 1000 });
    Object.assign(apiSettings.vector.queryRewrite, { url: 'https://synthetic.invalid/v1', model: 'synthetic', retries: 0 });
    ctx.getRequestHeaders = () => ({ 'Content-Type': 'application/json' });
    vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(windowStart);
    vi.spyOn(embedding, 'embedTexts').mockResolvedValue([new Float32Array([1, 0])]);
    vi.spyOn(knowledge, 'listKnowledgeMetadata').mockResolvedValue([{ id: 'synthetic-file', database: currentVectorDb()!,
        name: '合成设定', delimiter: '===', chunkCount: 1, enabled: true, embedding: knowledge.embeddingIdentity(), revision: '1' }]);
    vi.spyOn(knowledge, 'searchKnowledge').mockResolvedValue({ text: '', status: '未命中', hits: [] });
    return vi.spyOn(embedding, 'fetchWithTimeoutRetry').mockImplementation(async () =>
        Response.json({ choices: [{ message: { content: 'INTENT: 查找当前剧情线索\nQ: 合成线索' } }] }));
}

test.each(['normal', 'regenerate', 'swipe'])('%s Query request includes verified leaf/higher history before transport and excludes the replaced tail', async type => {
    ctx.chat[3].extra!.bbs_leaf = leaf('second-history', '第二条历史摘要');
    ctx.chat[3].is_system = true; ctx.chat[3].extra!.bbs_hidden = true;
    ctx.chat.push(message(true, '最新用户输入'), message(false, '本轮将被替换的末楼正文'));
    ctx.chat[5].swipe_id = 0; ctx.chat[5].swipes = [ctx.chat[5].mes];
    ctx.chat[5].extra!.bbs_leaf = leaf('tail', '本轮旧页摘要');
    memory.summaries.push({ id: 'historical-high', text: '独立且完整的历史总结', level: 1, auto: true,
        childIds: ['second-history'], createdAt: 1 },
        { id: 'tail-parent', text: '包含旧末楼的总结', level: 1, auto: true, childIds: ['history', 'tail'], createdAt: 1 });
    await syncDaily();
    const request = queryRequest(4);
    await start(type); await prepareGeneration(vi.fn(), type);
    expect(request).toHaveBeenCalledOnce();
    const sent = JSON.parse(request.mock.calls[0][1].body as string).messages as { role: string; content: string }[];
    expect(sent[0].content).toContain('[历史剧情摘要]');
    expect(sent[0].content).toContain('未受影响的历史摘要');
    expect(sent[0].content).toContain('独立且完整的历史总结');
    const all = sent.map(m => m.content).join('\n');
    expect(all).toContain('最新用户输入');
    expect(all).not.toContain('本轮将被替换的末楼正文');
    expect(all).not.toContain('本轮旧页摘要');
    expect(all).not.toContain('包含旧末楼的总结');
    expect(fetch).not.toHaveBeenCalled();
});

test.each(['private', 'excluded', 'review', 'changed-prefix', 'cold'] as const)('swipe Query cannot use %s history through the prefix fallback', async mode => {
    memory.summaries.push({ id: 'sensitive-high', text: '对应的历史总结', level: 1, auto: true, childIds: ['history'], createdAt: 1 });
    const view = await syncDaily();
    if (['private', 'excluded', 'review'].includes(mode)) {
        const prior = view.memories.find(m => m.hostId === 'history')!;
        await lib.transaction(['memory_revisions'], 'readwrite', tx => tx.put('memory_revisions', { ...prior,
            ...(mode === 'private' ? { visibility: 'private' } : mode === 'excluded' ? { recall: false }
                : { sourceRecovery: { version: 1, reason: 'missing_basis', snapshot: 'missing-proof' } }),
        } as MemoryRevision));
    }
    if (mode === 'cold') { dispose?.(); dispose = bindDaily(); }
    const request = queryRequest(2);
    await start();
    if (mode === 'changed-prefix') ctx.chat[0].mes += ' changed';
    await prepareGeneration(vi.fn(), 'swipe');
    expect(request).toHaveBeenCalledOnce();
    const sent = JSON.parse(request.mock.calls[0][1].body as string).messages;
    expect(sent[0].content).not.toContain('未受影响的历史摘要');
    expect(sent[0].content).not.toContain('对应的历史总结');
    expect(summaryAllowed('history')).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
});

test.each([false, true])('real generation/bridge/recall: vector=%s normal, swipe and regenerate retain history', async enabled => {
    apiSettings.vector.enabled = enabled;
    await syncDaily(); expect(buildHistoryInjectionText()).toContain('未受影响的历史摘要');
    expect(currentVectorDb()).toMatch(/^mnemosyne_vec_/); expect(recallScopes()).toEqual(['chat:synthetic']);
    const sync = vi.spyOn(bridge, 'syncDaily');
    for (const type of ['normal', 'swipe', 'regenerate']) {
        await start(type); const abort = vi.fn(); sync.mockClear();
        await prepareGeneration(abort, type);
        expect(injected()).toContain('未受影响的历史摘要'); expect(abort).not.toHaveBeenCalled();
        expect(sync).toHaveBeenCalledOnce(); // 召回复用本轮已经检查过的归档结果。
        if (enabled) {
            // A blocked archive used to be silently reported as no recall needed.
            if (recallDebug.summaryStatus === '归档失败') {
                expect(recallDebug.status).toBe('召回失败'); expect(recallDebug.detail).toBeTruthy();
            } else expect(recallDebug.status).toBe('无需召回');
        }
    }
    expect(fetch).not.toHaveBeenCalled();
});

test('swipe prefix is read-only, leaves full archive pending, and never grants full canonical access', async () => {
    const view = await syncDaily(), before = (await exportLibrary(lib)).data;
    await start(); vi.mocked(ctx.saveChat).mockClear(); vi.mocked(ctx.saveMetadata).mockClear();
    const tx = vi.spyOn(lib, 'transaction');
    await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toContain('未受影响的历史摘要');
    expect(tx.mock.calls.every(([, mode]) => mode === 'readonly')).toBe(true);
    expect(ctx.saveChat).not.toHaveBeenCalled(); expect(ctx.saveMetadata).not.toHaveBeenCalled();
    expect(dailyState.pending).toBe(true); expect(canonicalLeaves()).toEqual([]);
    await expect(syncDaily()).rejects.toThrow('暂不归档');
    expect((await capture(lib, view.branch.id)).refs).toEqual(view.refs);
    expect((await exportLibrary(lib)).data).toEqual(before);
});

test('tail summary and its compressed ancestor are excluded; independent historical child survives', async () => {
    ctx.chat[3].extra!.bbs_leaf = leaf('tail', '末楼旧页摘要');
    memory.summaries.push({ id: 'parent', text: '包含旧末楼的压缩摘要', level: 1, auto: true, childIds: ['history', 'tail'], createdAt: 1 });
    await syncDaily(); await start(); await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toContain('未受影响的历史摘要');
    expect(injected()).not.toContain('包含旧末楼'); expect(injected()).not.toContain('末楼旧页摘要');
    expect(summaryAllowed('tail')).toBe(false); expect(summaryAllowed('parent')).toBe(false);
});

test.each([false, true])('manually confirmed L0 (recovered=%s) remains usable with its complete basis before the swipe', async recovered => {
    await syncDaily(); ctx.chat[0].mes = '人工确认过的新问题'; invalidateDaily();
    // Restore the review state of an old database before testing the unchanged
    // read-only swipe prefix. New edits normally retire this old summary.
    const original = canonical.synchronize;
    const seed = vi.spyOn(canonical, 'synchronize').mockImplementationOnce((library, observation, baseline, captured) =>
        original(library, observation, baseline && { ...baseline, retireHistory: false }, captured));
    let changed = await syncDaily(); seed.mockRestore(); const id = changed.memories[0].id;
    if (recovered) {
        await lib.transaction(['memory_revisions'], 'readwrite', tx => tx.put('memory_revisions', { ...changed.memories[0], sourceRecovery: { version: 1, reason: 'missing_basis', snapshot: 'missing' } } as MemoryRevision));
        changed = await capture(lib, changed.branch.id);
    }
    expect((await statuses(lib, changed)).get(id)).toBe('needs_review');
    await confirmRecoveredSummaries(lib, changed, [id]); await syncDaily();
    await start(); await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toContain('未受影响的历史摘要');
});

test('legacy full-snapshot review cannot authorize a prefix summary depending on the excluded tail', async () => {
    const view = await syncDaily(), original = view.memories[0];
    const changed: MemoryRevision = { ...original, inputRefs: [view.refs[3]], coverage: [] };
    await lib.transaction(['memory_revisions', 'reviews'], 'readwrite', async tx => {
        await tx.put('memory_revisions', changed);
        await tx.add('reviews', { ...row('review'), branch: view.branch.id, story: view.branch.story,
            owner: changed.id, snapshot: view.snapshot.id, decision: 'compatible', origin: 'manual', created: Date.now() } as Review);
    });
    expect((await statuses(lib, await capture(lib, view.branch.id))).get(changed.id)).toBe('valid');
    expect((await statuses(lib, await capture(lib, view.branch.id, 3))).get(changed.id)).toBe('needs_review');
    await start(); await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toBe(''); expect(summaryAllowed('history')).toBe(false);
});

test.each(['edit-prefix', 'summary-payload', 'pending-prefix', 'stream-tail', 'stopped', 'ended'] as const)('%s cannot borrow the old history projection', async change => {
    await syncDaily(); await start();
    if (change === 'edit-prefix') ctx.chat[0].mes += ' changed';
    if (change === 'summary-payload') ctx.chat[1].extra!.bbs_leaf!.text += ' changed';
    if (change === 'pending-prefix') ctx.chat[1].extra![REPLY_FINALITY_KEY] = { state: 'pending' };
    if (change === 'stream-tail') { ctx.chat[3].mes = '新流式片段'; ctx.streamingProcessor = { messageId: 3, isFinished: false }; }
    if (change === 'stopped') await emit('GENERATION_STOPPED');
    if (change === 'ended') await emit('GENERATION_ENDED');
    await prepareGeneration(vi.fn(), 'swipe'); expect(injected()).toBe(''); expect(summaryAllowed('history')).toBe(false);
});

test.each(['scope', 'chat-array', 'branch-epoch', 'database'] as const)('a %s change during the readonly prefix read never publishes old history', async change => {
    await syncDaily(); await start();
    const originalCapture = canonical.capture;
    vi.spyOn(canonical, 'capture').mockImplementationOnce(async (...args) => {
        const view = await originalCapture(...args);
        if (change === 'scope') ctx.getCurrentChatId = () => 'other-chat';
        if (change === 'chat-array') ctx.chat = [...ctx.chat];
        if (change === 'branch-epoch') await lib.transaction(['branches'], 'readwrite', tx => tx.put('branches', { ...view.branch, epoch: view.branch.epoch + 1 } as Branch));
        if (change === 'database') { const next = await Library.open(freshLibraryName()); await activateLibrary(next); lib = next; }
        return view;
    });
    const abort = vi.fn(); await prepareGeneration(abort, 'swipe');
    expect(injected()).toBe(''); expect(summaryAllowed('history')).toBe(false);
    if (change === 'scope' || change === 'chat-array') expect(abort).toHaveBeenCalledWith(true);
});

test.each(['token', 'chat', 'database'] as const)('history permission expires immediately after %s changes', async change => {
    await syncDaily(); await start(); await prepareGeneration(vi.fn(), 'swipe');
    expect(summaryAllowed('history')).toBe(true);
    if (change === 'token') { ctx.streamingProcessor = { messageId: 3, isFinished: false }; await emit('STREAM_TOKEN_RECEIVED'); }
    if (change === 'chat') { ctx.getCurrentChatId = () => 'other-chat'; await emit('CHAT_CHANGED'); }
    if (change === 'database') { const next = await Library.open(freshLibraryName()); await activateLibrary(next); lib = next; }
    expect(summaryAllowed('history')).toBe(false);
    expect(await preparePromptHistory('swipe')).toBe(false);
});

test('canceling a new swipe and returning to the saved page restores normal archival behavior', async () => {
    await syncDaily(); const oldExtra = structuredClone(ctx.chat[3].extra);
    await start(); await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toContain('未受影响的历史摘要');
    await emit('GENERATION_STOPPED');
    ctx.chat[3].swipe_id = 0; ctx.chat[3].extra = oldExtra;
    await emit('MESSAGE_SWIPED', 3); await syncDaily();
    expect(dailyState.pending).toBe(false); expect(canonicalLeaves()).toHaveLength(1);
    expect(buildHistoryInjectionText()).toContain('未受影响的历史摘要');
});

test.each(['run', 'head', 'view', 'binding-scope', 'prefix-leaf'] as const)('a %s change during validity checks prevents publishing the prefix', async change => {
    await syncDaily(); await start();
    const originalStatuses = canonical.statuses;
    vi.spyOn(canonical, 'statuses').mockImplementationOnce(async (...args) => {
        const result = await originalStatuses(...args), view = args[1];
        if (change === 'run') await emit('GENERATION_STARTED', 'swipe');
        if (change === 'head' || change === 'view') await lib.transaction(['branches'], 'readwrite', tx =>
            tx.put('branches', { ...view.branch, [change]: 'different-version' } as Branch));
        if (change === 'binding-scope') (ctx.chatMetadata.mnemosyne_binding_v1 as any).scope = 'other-scope';
        if (change === 'prefix-leaf') ctx.chat[1].extra!.bbs_leaf!.text = 'changed while checking';
        return result;
    });
    await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toBe(''); expect(summaryAllowed('history')).toBe(false);
});

// TT emits GENERATION_STARTED before deleting the old answer for regenerate.
// Observe the live host prompts at the interceptor boundary, not just call history.
async function queryFailureSetup(type: string) {
    const slots: Record<string, {value: string; depth: number}> = {};
    Object.assign(ctx, { extensionPrompts: slots });
    vi.mocked(ctx.setExtensionPrompt!).mockImplementation((key, value, _pos, depth) => { slots[key] = { value, depth }; });
    memory.summaries.push({ id: 'verified', text: '合成高层前情', level: 1, auto: true, childIds: ['history'], createdAt: 2 });
    if (type === 'normal') ctx.chat.pop();
    await syncDaily();
    const request = queryRequest(2);
    if (type === 'regenerate') {
        await emit('GENERATION_STARTED', type);
        ctx.chat.pop();
        await emit('MESSAGE_DELETED', 3);
    } else await start(type);
    return { slots, request };
}

test.each(['normal', 'regenerate', 'swipe'])('%s Query 失败暂停生成，保留有效的顶部高层前情', async type => {
    const { slots, request } = await queryFailureSetup(type);
    request.mockResolvedValueOnce(new Response('合成故障', { status: 503 }));
    const abort = vi.fn();
    await prepareGeneration(abort, type);
    expect(abort).toHaveBeenCalledWith(true);
    expect(recallDebug.status).toContain('召回失败：Query');
    expect(slots.mnemosyne_vector_recall.value).toBe('');
    expect(slots.mnemosyne_memory_history).toMatchObject({ depth: 9999, value: expect.stringContaining('合成高层前情') });
});

test.each(['normal', 'regenerate', 'swipe'])('%s Query 失败时补回等待中丢失的宿主提示槽', async type => {
    const { slots, request } = await queryFailureSetup(type);
    request.mockImplementationOnce(async () => {
        delete slots.mnemosyne_memory_history;
        throw new Error('合成 Query 超时');
    });
    const abort = vi.fn();
    await prepareGeneration(abort, type);
    expect(abort).toHaveBeenCalledWith(true);
    expect(recallDebug.status).toContain('召回失败：Query');
    expect(slots.mnemosyne_memory_history?.value).toContain('合成高层前情');
    expect(slots.mnemosyne_vector_recall.value).toBe('');
    expect(request).toHaveBeenCalledOnce();
});

test.each(['normal', 'regenerate', 'swipe'])('%s Query 等待中后台追加高层总结，放行时前情不留空', async type => {
    const { slots, request } = await queryFailureSetup(type);
    request.mockImplementationOnce(async () => {
        addSummary({ id: 'later', text: '新高层前情', level: 2, auto: true, childIds: ['verified'] });
        refreshInjection();
        throw new Error('合成 Query 失败');
    });
    await prepareGeneration(vi.fn(), type);
    expect(request).toHaveBeenCalledOnce();
    expect(slots.mnemosyne_memory_history.value).toContain('合成高层前情');
    expect(slots.mnemosyne_memory_history.value).not.toContain('新高层前情');
    expect(recallDebug.status).toContain('召回失败：Query');
    expect(slots.mnemosyne_vector_recall.value).toBe('');
});

test('上次答复尚未归档即新建 swipe，仍可核验截至最新用户楼的完整历史', async () => {
    const tail = ctx.chat.pop()!;
    await syncDaily();
    ctx.chat.push(tail);
    await start();
    await prepareGeneration(vi.fn(), 'swipe');
    expect(injected()).toContain('未受影响的历史摘要');
    expect(injected()).not.toContain('上一版末楼正文');
    expect(canonicalLeaves()).toEqual([]);
    expect(dailyState.pending).toBe(true);
});

test('swipe Query 等待中同一轮重复通知不撤销已核验的前情', async () => {
    const { slots, request } = await queryFailureSetup('swipe');
    request.mockImplementationOnce(async () => {
        bridge.scheduleDaily();
        throw new Error('合成 Query 超时');
    });
    await prepareGeneration(vi.fn(), 'swipe');
    expect(request).toHaveBeenCalledOnce();
    expect(slots.mnemosyne_memory_history.value).toContain('合成高层前情');
    expect(summaryAllowed('history')).toBe(true);
});

test.each(['normal', 'regenerate', 'swipe'])('%s Query 中明确撤销权限后，不能回填旧提示', async type => {
    const { slots, request } = await queryFailureSetup(type);
    request.mockImplementationOnce(async () => {
        invalidateDaily('合成权限已撤销');
        throw new Error('合成 Query 失败');
    });
    await prepareGeneration(vi.fn(), type);
    expect(request).toHaveBeenCalledOnce();
    expect(slots.mnemosyne_memory_history.value).toBe('');
    expect(slots.mnemosyne_vector_recall.value).toBe('');
    expect(summaryAllowed('history')).toBe(false);
});

async function addStateAtCurrentFloor() {
    apiSettings.summaryOnlyMode = false;
    const initial = await syncDaily();
    await editEvent(lib, initial, null, { title: '合成前情约定', status: 'open', keywords: [] },
        { memory: initial.memories[0].id, active: true, kind: 'progress' });
    const def = newTable(initial, '合成状态表');
    def.columns = [{ id: 'key', name: '事项', type: 'text', mode: 'replace', description: '' }];
    await saveTable(lib, await syncDaily(), def);
    await applyRows(lib, await syncDaily(), (await lib.get<TableDef>('custom_table_defs', def.id))!,
        [{ row_id: null, values: { key: '合成前情记录' } }], false);
    await syncDaily();
}

test.each(['normal', 'regenerate', 'swipe'])('%s Query 失败后仍有旧回复之前已确认的事件和表格', async type => {
    const tail = ctx.chat.pop()!;
    await addStateAtCurrentFloor();
    ctx.chat.push(tail);
    const { slots, request } = await queryFailureSetup(type);
    request.mockResolvedValueOnce(new Response('合成故障', { status: 503 }));
    await prepareGeneration(vi.fn(), type);
    expect(request).toHaveBeenCalledOnce();
    expect(slots.mnemosyne_memory_history.value).toContain('合成高层前情');
    expect(slots.mnemosyne_memory_state.value).toContain('合成前情约定');
    expect(slots.mnemosyne_memory_state.value).toContain('合成前情记录');
});

test('新 swipe 不沿用被替换楼层上新增的事件或表格，不开放当前档案', async () => {
    await addStateAtCurrentFloor();
    expect(bridge.persistentEventText()).toContain('合成前情约定');
    expect(bridge.dailyTableText()).toContain('合成前情记录');
    const { slots } = await queryFailureSetup('swipe');
    await prepareGeneration(vi.fn(), 'swipe');
    expect(slots.mnemosyne_memory_history.value).toContain('合成高层前情');
    expect(slots.mnemosyne_memory_state.value).not.toContain('合成前情约定');
    expect(slots.mnemosyne_memory_state.value).not.toContain('合成前情记录');
    expect(canonicalLeaves()).toEqual([]);
});

test('新 swipe 核验表格失败不连带丢失前情和事件，表格只检查一次', async () => {
    const tail = ctx.chat.pop()!;
    await addStateAtCurrentFloor();
    ctx.chat.push(tail);
    const { slots } = await queryFailureSetup('swipe');
    const original = lib.get.bind(lib);
    const reads = vi.spyOn(lib, 'get').mockImplementation((store, key) => {
        if (store === 'table_history') throw new Error('合成表格读取失败');
        return original(store, key);
    });
    await prepareGeneration(vi.fn(), 'swipe');
    expect(reads.mock.calls.filter(([store]) => store === 'table_history')).toHaveLength(1);
    expect(slots.mnemosyne_memory_history.value).toContain('合成高层前情');
    expect(slots.mnemosyne_memory_state.value).toContain('合成前情约定');
    expect(slots.mnemosyne_memory_state.value).not.toContain('合成前情记录');
    expect(bridge.dailyTableText()).toBe('');
    expect(bridge.persistentEventText()).toBe('');
});

test('追加父节点时不能借旧 ID 注入新文字', async () => {
    const { slots, request } = await queryFailureSetup('normal');
    request.mockImplementationOnce(async () => {
        addSummary({ id: 'verified', text: '冲突的高层总结', level: 2, auto: true, childIds: ['history'] });
        refreshInjection();
        throw new Error('合成 Query 超时');
    });
    await prepareGeneration(vi.fn(), 'normal');
    expect(request).toHaveBeenCalledOnce();
    expect(slots.mnemosyne_memory_history.value).toBe('');
});

test('重新生成在 Query 中途换绑档案，放行前不沿用旧前情', async () => {
    const { slots, request } = await queryFailureSetup('regenerate');
    request.mockImplementationOnce(async () => {
        ctx.chatMetadata.mnemosyne_binding_v1 = { scope: bridge.hostScope(), branch: 'other-branch' };
        throw new Error('合成 Query 失败');
    });
    await prepareGeneration(vi.fn(), 'regenerate');
    expect(request).toHaveBeenCalledOnce();
    expect(slots.mnemosyne_memory_history.value).toBe('');
    expect(slots.mnemosyne_vector_recall.value).toBe('');
});

function installGuard() {
    const slots: NonNullable<STContext['extensionPrompts']> = {};
    ctx.extensionPrompts = slots;
    vi.mocked(ctx.setExtensionPrompt!).mockImplementation((key, value, position, depth) => { slots[key] = { value, depth, position }; });
    ctx.eventTypes.GENERATE_AFTER_DATA = 'final-prompt';
    const stop = ctx.stopGeneration = vi.fn(() => true);
    const warning = vi.fn();
    Object.assign(window, { toastr: { warning } });
    bindPromptCheck(ctx); clearGenerationPauses();
    return { slots, stop, warning, abort: vi.fn() };
}

test.each(['normal', 'regenerate', 'swipe', 'continue'])('%s 写入正常但组装丢前情，只暂停本次真实请求', async type => {
    const { slots, stop, warning, abort } = installGuard();
    await syncDaily(); await start(type);
    await prepareGeneration(abort, type);
    expect(abort).not.toHaveBeenCalled();
    expect(slots.mnemosyne_memory_history.value).toContain('未受影响的历史摘要');
    const dropped = { prompt: [{ role: 'user', content: '只有用户输入，没有前情' }] };
    await emit('final-prompt', dropped, true);
    expect(stop).not.toHaveBeenCalled();
    await emit('final-prompt', dropped, false); await emit('final-prompt', dropped, false);
    expect(stop).toHaveBeenCalledOnce(); expect(warning).toHaveBeenCalledOnce();
    expect(warning.mock.calls[0][0]).toContain('正文生成已暂停');
    expect(generationPauses.value[0]).toMatchObject({ type, stage: '请求组装后', slot: '仍在', stopped: true,
        after: { candidates: 1, nodes: 1 } });
    const log = localStorage.getItem('mnemosyne.generation-pauses.v1')!;
    expect(log).not.toMatch(/未受影响|用户输入|synthetic|API_KEY|初稿|合成答复/);
});

test.each(['multimodal', 'string', 'chat', 'stop', 'next', 'end'])('放行完整前情或解除过期监听，不影响其他请求 %s', async mode => {
    const { slots, stop, warning, abort } = installGuard();
    await syncDaily(); await start('normal'); await prepareGeneration(abort, 'normal');
    const text = slots.mnemosyne_memory_history.value;
    if (mode === 'chat') await emit('CHAT_CHANGED');
    if (mode === 'stop') await emit('GENERATION_STOPPED');
    if (mode === 'next') await emit('GENERATION_STARTED', 'quiet');
    if (mode === 'end') await emit('GENERATION_ENDED');
    const prompt = mode === 'multimodal' ? [{ role: 'system', content: [{ type: 'text', text }] }] :
        mode === 'string' ? '合成提示' + text + '合成问题' : [];
    const reads = vi.spyOn(lib, 'transaction'), stringify = vi.spyOn(JSON, 'stringify');
    await emit('final-prompt', { prompt }, false);
    expect(stringify.mock.calls.some(([item]) => item === prompt)).toBe(false);
    expect(reads).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled(); expect(abort).not.toHaveBeenCalled();
    expect(warning).not.toHaveBeenCalled(); expect(generationPauses.value).toEqual([]);
});

test('TT 静默拒绝写入时拦截并可脱敏导出，记录数量有限', async () => {
    const { abort, warning } = installGuard();
    vi.mocked(ctx.setExtensionPrompt!).mockImplementation(() => {});
    await syncDaily();
    for (let i = 0; i < 25; i++) await prepareGeneration(abort, 'normal');
    expect(abort).toHaveBeenCalledTimes(25); expect(warning).toHaveBeenCalledTimes(25);
    expect(generationPauses.value).toHaveLength(24);
    expect(generationPauses.value[0]).toMatchObject({ stage: '前情写入', slot: '写入不一致' });
    const link = { click: vi.fn(), href: '', download: '' };
    vi.stubGlobal('document', { createElement: () => link, removeEventListener: vi.fn() });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic');
    exportGenerationPauses();
    const exported = await (create.mock.calls[0][0] as Blob).text();
    expect(JSON.parse(exported)).toMatchObject({ schema: 1, pauses: generationPauses.value });
    expect(exported).not.toMatch(/未受影响|合成问题|synthetic/);
    expect(link.click).toHaveBeenCalledOnce();
    clearGenerationPauses(); expect(generationPauses.value).toEqual([]);
});

test('swipe 召回基于只读前缀，不能清理全量向量索引或用旧页正文', async () => {
    const { abort, slots } = installGuard();
    const view = await syncDaily();
    const doc = view.memories.find(m => m.hostId === 'history')!;
    queryRequest(2);
    Object.assign(apiSettings.vector.recall, { minAiFloors: 0, bm25Candidates: 20, rerankCandidates: 20,
        fusionCandidates: 20, rrfCount: 1, bm25Count: 1, fullTextCount: 1, finalRecallCount: 3 });
    const index = vi.spyOn(indexing, 'ensureRecallIndex');
    vi.spyOn(vector, 'vecSearch').mockResolvedValue({ results: [] });
    vi.spyOn(lexical, 'searchBm25').mockImplementation(async request => {
        expect(request.documents.map(d => d.id)).toEqual([doc.id]);
        return { persistent: false, hits: [{ id: doc.id, score: 10 }] };
    });
    vi.spyOn(embedding, 'rerankDocuments').mockResolvedValue([{ index: 0, score: .99 }]);
    await start(); await prepareGeneration(abort, 'swipe');
    expect(recallDebug.status).toBe('召回完成');
    expect(canonicalLeaves()).toEqual([]); expect(index).not.toHaveBeenCalled();
    expect(slots.mnemosyne_vector_recall.value).toContain('合成答复');
    expect(slots.mnemosyne_vector_recall.value).not.toContain('上一版末楼正文');
    expect(abort).not.toHaveBeenCalled();
});

test('组装后同长度旧文本不能代替当前前情', async () => {
    const { slots, stop } = installGuard();
    await syncDaily(); await prepareGeneration(vi.fn(), 'normal');
    const old = slots.mnemosyne_memory_history.value.replace('历史摘要', '过期摘要');
    await emit('final-prompt', { prompt: old }, false);
    expect(stop).toHaveBeenCalledOnce();
});

test('召回阶段失败只通知一次，导出记录不含服务端原始错误', async () => {
    const { warning, abort } = installGuard();
    const { request } = await queryFailureSetup('normal');
    request.mockRejectedValueOnce(new Error('API_KEY 合成隐私片段'));
    await prepareGeneration(abort, 'normal');
    expect(abort).toHaveBeenCalledExactlyOnceWith(true);
    expect(warning).toHaveBeenCalledOnce();
    expect(warning.mock.calls[0][0]).toContain('Query');
    expect(generationPauses.value[0]).toMatchObject({ stage: '召回', recall: '召回失败', recallReason: 'Query 重写' });
    expect(JSON.stringify(generationPauses.value)).not.toMatch(/API_KEY|合成隐私|合成角色|合成高层前情/);
});

test('已核验的前情在召回中失效时不能当成正常无前情', async () => {
    const { abort } = installGuard();
    const { request } = await queryFailureSetup('normal');
    request.mockImplementationOnce(async () => {
        invalidateDaily('合成撤销权限');
        return Response.json({ choices: [{ message: { content: 'INTENT: 合成意图\nQ: 合成问题' } }] });
    });
    await prepareGeneration(abort, 'normal');
    expect(abort).toHaveBeenCalledExactlyOnceWith(true);
    expect(generationPauses.value[0]).toMatchObject({ before: { nodes: 1 }, after: { source: '档案权限失效', nodes: 0 } });
});
