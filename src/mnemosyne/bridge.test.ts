import * as sourceSyncGuard from './source-sync-guard';
import * as backupWorker from './backup-worker-client';
import * as backupRuntime from './core-backup-runtime';
import { CoreBackups } from './core-backups';
import { summaryResponses, summaryResponseUi } from '@/memory/summary-response';
import * as hostContext from '@/st/context';
import * as bridge from './bridge';
import { withoutTableHistory, observation } from './fixtures';
import { summaryEditPrompt, prepareSummaryEditPrompt, resolveSummaryEdit, deferSummaryEdit, bindSummaryEditPrompt } from './summary-edit-prompt';
import { previewArchiveDeletion } from './archive-deletion';
import { fingerprint, row, STORES, type Branch, type Memory, type MemoryView } from './model';
import { publishMemoryView } from './memory-selections';
import { commitReconnect } from './binding-recovery';
import { previewRoleRepairs, confirmRoleRepairs } from './source-role-repair';
import { exportLibrary, restoreLibrary } from './migration';
import * as client from '@/api/client';
import * as api from '@/api/settings';
import { recoverSummaryResponse, summarizeFloor, regenerateHigherSummary, summarizeSelected, resummarizeNow } from '@/memory/engine';
import { invalidateSummaryAncestors } from '@/memory/apply';
import 'fake-indexeddb/auto';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { Library, Transaction, activateLibrary, freshLibraryName } from './db';
import { serializeDailyActivation, beginVisibleSummaryCommit, bindDaily, syncDaily, dailyState, canonicalLeaves, invalidateDaily, hostVersion, dailyCurrent, captureSummaryEvidence, assertSummaryEvidence, attachSummaryEvidence, confirmFork, dailyBranchChoices, hiddenRoleRepairRefs, dailyBranch, previewArchiveReconnect, reconnectArchive, deleteDailyArchive, chooseNewStory, readDailyReview } from './bridge';
import { memory } from '@/memory/store';
import { JAILBREAK_PROMPT } from '@/memory/prompts';
import { createEmptyMemory } from '@/memory/types';
import { type STContext, type STMessage } from '@/st/context';
import { capture, statuses } from './canonical';
import * as canonical from './canonical';
import { editEvent, eventView } from './events';
import { buildHistoryInjectionText, selectInjectionNodes } from '@/memory/inject';
let lib: Library, ctx: STContext, dispose: (() => void) | undefined;
const message = (user: boolean, text: string): STMessage => ({ name: user ? 'User' : 'Character', is_user: user, is_system: false, mes: text, extra: {} });
beforeEach(async () => {
    backupRuntime.coreBackupState.enabled = false; backupRuntime.coreBackupState.available = false;
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
    Object.assign(memory, createEmptyMemory());
    ctx = { chat: [message(true, '合成问题'), message(false, '合成答复')], chatMetadata: {}, characters: [{ name: '合成角色', avatar: 'synthetic.png' }], characterId: 0,
        getCurrentChatId: () => 'synthetic', saveChat: vi.fn().mockResolvedValue(undefined), saveMetadata: vi.fn().mockResolvedValue(undefined),
        eventTypes: {}, eventSource: { on: vi.fn(), off: vi.fn() }, setExtensionPrompt: vi.fn() } as unknown as STContext;
    ctx.chat[1].extra!.bbs_leaf = { id: 'legacy-leaf', text: '合成旧摘要', delta: {}, createdAt: 1, v: 1, swipe: 0 };
    vi.stubGlobal('window', { SillyTavern: { getContext: () => ctx } });
    lib = await Library.open(freshLibraryName());
    await activateLibrary(lib);
    dispose = bindDaily();
});
afterEach(() => { dispose?.(); lib.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
// Seed the retained-review state of an older installed database. Production
// reconciliation still uses latest-only retention after this one fixture write.
async function legacyReviewFixture() {
    const original = canonical.synchronize;
    const seed = vi.spyOn(canonical, 'synchronize').mockImplementationOnce((library, observation, baseline, captured) =>
        original(library, observation, baseline && { ...baseline, retireHistory: false }, captured));
    try { return await syncDaily(); } finally { seed.mockRestore(); }
}
// Older versions removed affected higher selections while leaving their host
// summaries and exact retired fingerprints available for explicit recovery.
async function legacyRetiredHigherFixture(hostIds: string[]) {
    const view = await syncDaily(), targets = new Set(hostIds);
    await lib.transaction(STORES, 'readwrite', async tx => {
        const branch = (await tx.get<Branch>('branches', view.branch.id))!;
        const selected: MemoryView = { ...row('mv'), branch: branch.id, selections: { ...view.selection.selections } };
        for (const memory of view.memories) if (targets.has(memory.hostId)) {
            const family = (await tx.get<Memory>('memories', memory.owner))!;
            await tx.put('memories', { ...family, retiredFingerprint: memory.fingerprint } as Memory);
            delete selected.selections[memory.owner];
        }
        await publishMemoryView(tx, selected, view.selection);
        await tx.put('branches', { ...branch, view: selected.id, epoch: branch.epoch + 1 } as Branch);
    });
    invalidateDaily();
    return syncDaily();
}

test('real bridge archives once, persists independent host IDs, and exposes canonical IDs/payloads', async () => {
    const first = await syncDaily();
    const second = await syncDaily();
    expect(second.refs).toEqual(first.refs);
    expect(ctx.saveChat).toHaveBeenCalledTimes(1);
    expect(ctx.chat[1].extra!.bbs_leaf!.id).toBe('legacy-leaf');
    const leaves = canonicalLeaves();
    expect(leaves).toHaveLength(1);
    expect(leaves[0].leafId).toMatch(/^mr_/);
    expect(leaves[0].mesFull).toBe('合成答复');
    expect((ctx.chatMetadata.mnemosyne_archive_v1 as any).status).toBe('saved');
    expect(dailyState.pending).toBe(false);
});

test('reopening an unchanged saved chat reads its current archive without saving the host or replaying writes', async () => {
    const original = await syncDaily();
    const name = lib.db.name;
    dispose?.(); lib.close();
    lib = await Library.open(name);
    await activateLibrary(lib);
    ctx.chat = JSON.parse(JSON.stringify(ctx.chat));
    ctx.chatMetadata = JSON.parse(JSON.stringify(ctx.chatMetadata));
    dispose = bindDaily();
    vi.mocked(ctx.saveChat).mockClear(); vi.mocked(ctx.saveMetadata).mockClear();
    const synchronize = vi.spyOn(canonical, 'synchronize'), transactions = vi.spyOn(lib, 'transaction');
    const reads = vi.spyOn(Transaction.prototype, 'rawGet');
    const reopened = await syncDaily();
    expect(reopened).toEqual(original);
    expect(ctx.saveChat).not.toHaveBeenCalled();
    expect(ctx.saveMetadata).not.toHaveBeenCalled();
    expect(synchronize).not.toHaveBeenCalled();
    expect(transactions.mock.calls.every(([, mode]) => mode === 'readonly')).toBe(true);
    expect(reads.mock.calls.filter(([store]) => store === 'source_bodies')).toHaveLength(original.refs.length);
    expect(reads.mock.calls.filter(([store]) => store === 'memory_revisions')).toHaveLength(original.memories.length);
    expect(dailyState.pending).toBe(false);
    expect(canonicalLeaves().map(m => m.leafId)).toEqual(original.memories.map(m => m.id));
});

test('switching back to an unchanged saved chat reuses its archive without resaving either chat', async () => {
    const original = await syncDaily();
    const saved = { chat: ctx.chat, metadata: ctx.chatMetadata };
    ctx.chat = [message(true, '另一个聊天'), message(false, '独立答复')];
    ctx.chatMetadata = {}; ctx.getCurrentChatId = () => 'second-saved-chat';
    invalidateDaily(); await syncDaily();
    ctx.chat = saved.chat; ctx.chatMetadata = saved.metadata; ctx.getCurrentChatId = () => 'synthetic';
    invalidateDaily();
    vi.mocked(ctx.saveChat).mockClear(); vi.mocked(ctx.saveMetadata).mockClear();
    const synchronize = vi.spyOn(canonical, 'synchronize');
    expect(await syncDaily()).toEqual(original);
    expect(synchronize).not.toHaveBeenCalled();
    expect(ctx.saveChat).not.toHaveBeenCalled(); expect(ctx.saveMetadata).not.toHaveBeenCalled();
});

test('cold reopen still reconciles an offline body edit even when the saved archive marker and text length match', async () => {
    const original = await syncDaily();
    dispose?.();
    ctx.chat[1].mes = '另一答复'; // Same length as 合成答复, with the old saved marker unchanged.
    dispose = bindDaily();
    vi.mocked(ctx.saveChat).mockClear();
    const synchronize = vi.spyOn(canonical, 'synchronize');
    const edited = await syncDaily();
    expect(synchronize).toHaveBeenCalledTimes(1);
    expect(ctx.saveChat).toHaveBeenCalledTimes(1);
    expect(edited.refs[1].revision).not.toBe(original.refs[1].revision);
    expect(edited.sources.get(edited.refs[1].revision)?.content).toBe('另一答复');
    expect(edited.memories).toEqual([]);
});

test('opening summary review reuses the checked archive without rereading bodies or saving the host', async () => {
    const view = await syncDaily();
    const captureSpy = vi.spyOn(canonical, 'capture'), statusSpy = vi.spyOn(canonical, 'statuses');
    vi.mocked(ctx.saveChat).mockClear(); vi.mocked(ctx.saveMetadata).mockClear();
    const first = await readDailyReview(), second = await readDailyReview();
    expect(first?.view).toBe(view); expect(second?.view).toBe(view);
    expect(first?.validity.get(view.memories[0].id)).toBe('valid');
    expect(captureSpy).not.toHaveBeenCalled(); expect(statusSpy).not.toHaveBeenCalled();
    expect(ctx.saveChat).not.toHaveBeenCalled(); expect(ctx.saveMetadata).not.toHaveBeenCalled();
});

test('summary review rejects stale cached epochs and reads fresh review decisions', async () => {
    await syncDaily();
    ctx.chat[0].mes = '改变摘要来源';
    invalidateDaily();
    const view = await legacyReviewFixture(), id = view.memories[0].id;
    expect((await readDailyReview())?.validity.get(id)).toBe('needs_review');
    await canonical.keepSummary(lib, view, id);
    const captureSpy = vi.spyOn(canonical, 'capture');
    const result = await readDailyReview();
    expect(captureSpy).toHaveBeenCalledTimes(1);
    expect(result?.validity.get(id)).toBe('valid');
    expect(result?.view.branch.epoch).toBeGreaterThan(view.branch.epoch);
});

test('summary review cannot publish cached data after a chat or database switch', async () => {
    const view = await syncDaily();
    const read = lib.get.bind(lib);
    const get = vi.spyOn(lib, 'get').mockImplementation(async (store, key) => {
        const result = await read(store, key);
        if (store === 'branches') ctx.chat[0].mes = '读取期间编辑';
        return result as any;
    });
    await expect(readDailyReview()).rejects.toThrow('已改变');
    get.mockRestore();
    ctx.getCurrentChatId = () => 'different-chat';
    expect(await readDailyReview()).toBeNull();
    ctx.getCurrentChatId = () => 'synthetic';
    const next = await Library.open(freshLibraryName());
    await activateLibrary(next); lib = next;
    expect(await readDailyReview()).toBeNull();
    expect(await lib.get('branches', view.branch.id)).toBeUndefined();
});


test('never-opened chat auto-archives into its own story even with copied text and message keys', async () => {
    const first = await syncDaily();
    await editEvent(lib, first, null, { title: '只属于原聊天', status: 'open', keywords: [] }, { memory: first.memories[0].id, active: true, kind: 'progress' });
    const saved = { chat: JSON.parse(JSON.stringify(ctx.chat)), meta: JSON.parse(JSON.stringify(ctx.chatMetadata)) };
    ctx.chat = JSON.parse(JSON.stringify(saved.chat));
    ctx.chatMetadata = {}; // An older chat with no Mnemosyne metadata, even if text is identical.
    ctx.getCurrentChatId = () => 'never-opened-older-chat';
    Object.assign(memory, createEmptyMemory());
    invalidateDaily();
    expect(canonicalLeaves()).toEqual([]);
    expect(dailyState.status).toBe('等待当前聊天归档');
    expect(dailyState.branch).toBe('');
    const second = await syncDaily();
    expect(dailyState.status).toBe('已归档'); // This is automatic archive, not inheritance.
    expect(second.branch.story).not.toBe(first.branch.story);
    expect(second.branch.id).not.toBe(first.branch.id);
    expect(second.refs.every(ref => !first.refs.some(old => old.message === ref.message))).toBe(true);
    expect(second.memories.every(m => !first.memories.some(old => old.id === m.id))).toBe(true);
    expect(await eventView(lib, second)).toMatchObject({ storedCount: 0, cards: [] });
    expect(canonicalLeaves().map(m => m.leafId)).toEqual(second.memories.map(m => m.id));
    ctx.chat = saved.chat; ctx.chatMetadata = saved.meta; ctx.getCurrentChatId = () => 'synthetic';
    invalidateDaily();
    const back = await syncDaily();
    expect(back.branch.id).toBe(first.branch.id);
    expect((await eventView(lib, back)).cards[0].meta.title).toBe('只属于原聊天');
    expect((await dailyBranch())?.id).toBe(first.branch.id);
    expect(await lib.all('stories')).toHaveLength(2);
});

test('copied parent binding still pauses a new child before any canonical writes', async () => {
    const parent = await syncDaily();
    const before = await lib.all('branches');
    ctx.getCurrentChatId = () => 'unconfirmed-child';
    invalidateDaily();
    expect(dailyState.branch).toBe('');
    expect(canonicalLeaves()).toEqual([]);
    expect(await dailyBranch()).toBeNull();
    await expect(syncDaily()).rejects.toThrow('明确选择新故事或继承');
    expect(dailyState.conflict).toBe(true);
    expect(await lib.all('branches')).toEqual(before);
    expect((await capture(lib, parent.branch.id)).refs).toEqual(parent.refs);
});


test('rename then mistaken inheritance preserves original events; explicit reconnect restores original IDs', async () => {
    const original = await syncDaily();
    const eventId = await editEvent(lib, original, null, { title: '改名前的原事件', overview: '原概要', summarized: [original.memories[0].id], status: 'open', keywords: [] }, { memory: original.memories[0].id, active: true, kind: 'progress' });
    const before = await exportLibrary(lib);
    ctx.getCurrentChatId = () => 'renamed-chat';
    invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('改名');
    const mistaken = await confirmFork(original.branch.id, ctx.chat.length);
    expect(dailyState.review).toBe(0);
    expect((await eventView(lib, mistaken)).cards[0].meta.overview).toBe('原概要');
    expect((await exportLibrary(lib)).data.event_chains).toEqual(expect.arrayContaining(before.data.event_chains));
    const readonly = vi.spyOn(lib, 'transaction');
    const preview = await previewArchiveReconnect(original.branch.id);
    expect(preview.plan).toMatchObject({ events: 1, messages: 2, summaries: 1, displaced: { branch: { id: mistaken.branch.id } } });
    expect(readonly.mock.calls.every(([, mode]) => mode === 'readonly')).toBe(true);
    readonly.mockRestore();
    const recovered = await reconnectArchive(preview);
    expect(recovered.branch.id).toBe(original.branch.id);
    expect(recovered.refs).toEqual(original.refs);
    expect(recovered.memories.map(m => m.id)).toEqual(original.memories.map(m => m.id));
    expect((await eventView(lib, recovered)).cards[0]).toMatchObject({ chain: { id: eventId }, meta: { overview: '原概要' } });
    expect((await lib.all<any>('host_bindings', 'branch', mistaken.branch.id))[0]).toMatchObject({ detached: true, rebindSchema: 1 });
    expect(await lib.get('branches', mistaken.branch.id)).toBeDefined();
    expect((await dailyBranchChoices()).find(c => c.value === mistaken.branch.id)?.label).toContain('未连接');
    const after = await exportLibrary(lib);
    for (const store of ['event_chains', 'event_revisions', 'event_memberships', 'event_progress'] as const)
        expect(after.data[store]).toEqual(expect.arrayContaining(before.data[store]));
    dispose?.(); dispose = bindDaily();
    expect((await syncDaily()).branch.id).toBe(original.branch.id); // Cache cannot revive the detached branch.
    const restored = await restoreLibrary(after);
    lib = restored;
    dispose?.(); dispose = bindDaily();
    expect((await syncDaily()).branch.id).toBe(original.branch.id);
    expect((await eventView(lib, await syncDaily())).cards[0].chain.id).toBe(eventId);
});

test('backup taken before rename can be restored then reconnected without creating another empty archive', async () => {
    const original = await syncDaily();
    await editEvent(lib, original, null, { title: '备份中的事件', status: 'open', keywords: [] });
    const pack = await exportLibrary(lib);
    pack.version = 4; withoutTableHistory(pack); // User's actual pre-repair package format.
    const { checksum, ...base } = pack;
    pack.checksum = await fingerprint(base);
    ctx.getCurrentChatId = () => 'rename-after-backup';
    invalidateDaily();
    await confirmFork(original.branch.id, ctx.chat.length);
    lib = await restoreLibrary(pack);
    dispose?.(); dispose = bindDaily();
    await expect(syncDaily()).rejects.toThrow('接回原档案');
    expect(await lib.all('branches')).toHaveLength(1);
    const recovered = await reconnectArchive(await previewArchiveReconnect(original.branch.id));
    expect(recovered.branch.id).toBe(original.branch.id);
    expect((await eventView(lib, recovered)).cards[0].meta.title).toBe('备份中的事件');
});

test('reconnect rolls back a mid-transaction host change; detached binding schema rejects tampered exports', async () => {
    const original = await syncDaily();
    ctx.getCurrentChatId = () => 'renamed-chat';
    invalidateDaily();
    await confirmFork(original.branch.id, ctx.chat.length);
    const preview = await previewArchiveReconnect(original.branch.id);
    const before = await exportLibrary(lib);
    let checks = 0;
    await expect(commitReconnect(lib, preview.plan, () => ++checks === 1)).rejects.toThrow('已撤销');
    expect((await exportLibrary(lib)).data).toEqual(before.data);
    await reconnectArchive(preview);
    const after = await exportLibrary(lib);
    const detached = after.data.host_bindings.find((b: any) => b.detached) as any;
    detached.detached = 'true';
    await expect(restoreLibrary(after, false)).rejects.toThrow('重新绑定字段非法');
    detached.detached = false;
    await expect(restoreLibrary(after, false)).rejects.toThrow('重复宿主绑定');
});

test.each(['new-key', 'body', 'shorter', 'other-character'])('rename recovery rejects %s without changing any saved data', async kind => {
    const original = await syncDaily();
    ctx.getCurrentChatId = () => 'renamed-chat';
    invalidateDaily();
    if (kind === 'new-key') ctx.chat[0].extra!.mnemosyne_message_v1 = 'same-text-different-identity';
    if (kind === 'body') ctx.chat[1].mes += '正文不同';
    if (kind === 'shorter') ctx.chat.pop();
    if (kind === 'other-character') ctx.characters![0].avatar = 'other.png';
    const before = await exportLibrary(lib);
    await expect(previewArchiveReconnect(original.branch.id)).rejects.toThrow();
    expect((await exportLibrary(lib)).data).toEqual(before.data);
});

test('rename reconnect refuses a changed host or original branch after its read-only preview', async () => {
    const original = await syncDaily();
    ctx.getCurrentChatId = () => 'renamed-chat';
    invalidateDaily();
    let preview = await previewArchiveReconnect(original.branch.id);
    ctx.getCurrentChatId = () => 'another-chat';
    invalidateDaily();
    await expect(reconnectArchive(preview)).rejects.toThrow('聊天已改变');
    expect((await lib.all<any>('host_bindings'))[0].scope).toContain('synthetic');
    ctx.getCurrentChatId = () => 'renamed-chat';
    invalidateDaily();
    preview = await previewArchiveReconnect(original.branch.id);
    await editEvent(lib, original, null, { title: '预览后新事件', status: 'open', keywords: [] });
    await expect(reconnectArchive(preview)).rejects.toThrow('档案已改变');
    expect((await lib.all<any>('host_bindings'))[0].scope).toContain('synthetic');
});

test('background archive waits for a user-confirmed fork instead of observing half a binding', async () => {
    const parent = await syncDaily();
    ctx.getCurrentChatId = () => 'fork-with-background-sync';
    invalidateDaily();
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const fork = canonical.forkBranch;
    vi.spyOn(canonical, 'forkBranch').mockImplementationOnce(async (...args) => {
        entered(); await held; return fork(...args);
    });
    const choosing = confirmFork(parent.branch.id, ctx.chat.length);
    await started;
    const background = syncDaily();
    release();
    const [chosen, observed] = await Promise.all([choosing, background]);
    expect(observed.branch.id).toBe(chosen.branch.id);
    expect(observed.branch.id).not.toBe(parent.branch.id);
    expect((await dailyBranch())?.id).toBe(chosen.branch.id);
    expect(dailyState.conflict).toBe(false);
});

test('metadata save failure after reconnect retries the durable binding and preserves a real child', async () => {
    const original = await syncDaily();
    await editEvent(lib, original, null, { title: '原分支事件', status: 'open', keywords: [] });
    ctx.getCurrentChatId = () => 'actual-child';
    invalidateDaily();
    const child = await confirmFork(original.branch.id, ctx.chat.length);
    await editEvent(lib, child, null, { title: '子分支独有事件', status: 'open', keywords: [] });
    const childState = { chat: JSON.parse(JSON.stringify(ctx.chat)), metadata: JSON.parse(JSON.stringify(ctx.chatMetadata)) };
    ctx.getCurrentChatId = () => 'child-renamed';
    invalidateDaily();
    const preview = await previewArchiveReconnect(child.branch.id);
    vi.mocked(ctx.saveMetadata).mockRejectedValueOnce(new Error('合成宿主保存失败'));
    await expect(reconnectArchive(preview)).rejects.toThrow('宿主保存失败');
    ctx.chatMetadata = childState.metadata; // Reload from the unsaved old host file.
    dispose?.(); dispose = bindDaily();
    const recovered = await syncDaily();
    expect(recovered.branch.id).toBe(child.branch.id);
    expect((await eventView(lib, recovered)).cards.map(c => c.meta.title).sort()).toEqual(['原分支事件', '子分支独有事件'].sort());
    expect((await eventView(lib, await capture(lib, original.branch.id))).cards.map(c => c.meta.title)).toEqual(['原分支事件']);
    expect(await lib.all('branches')).toHaveLength(2);
});

test.each([false, true])('hide/unhide preserves source identity after reload (plugin marker=%s)', async pluginHidden => {
    const first = await syncDaily(), version = hostVersion();
    ctx.chat[0].is_system = true; // a hidden user message is still a user source
    ctx.chat[1].is_system = true;
    if (pluginHidden) ctx.chat[1].extra!.bbs_hidden = true;
    expect(hostVersion()).toBe(version);
    // A warm cache used to mask the role bug until switching chats or reloading.
    dispose?.(); dispose = bindDaily();
    let next = await syncDaily();
    expect(next.refs).toEqual(first.refs);
    expect(next.memories.map(m => m.id)).toEqual(first.memories.map(m => m.id));
    expect(dailyState.review).toBe(0);
    expect(selectInjectionNodes([], ctx.chat).map(n => n.id)).toEqual(['legacy-leaf']);
    ctx.chat.forEach(m => { m.is_system = false; delete m.extra!.bbs_hidden; });
    dispose?.(); dispose = bindDaily();
    next = await syncDaily();
    expect(next.refs).toEqual(first.refs);
    expect(selectInjectionNodes([], ctx.chat)).toEqual([]);
    expect(await lib.all('source_revisions')).toHaveLength(2);
});

test('legacy hidden-role misclassification recovers child events and highest summary without rewriting records', async () => {
    ctx.chat.push(message(true, '第二问'), message(false, '第二段正文'));
    ctx.chat[3].extra!.bbs_leaf = { id: 'second-leaf', text: '第二条摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
    memory.summaries.push(
        { id: 'level-1', text: '一级压缩', level: 1, createdAt: 3, auto: true, childIds: ['legacy-leaf', 'second-leaf'] },
        { id: 'level-2', text: '最高层剧情总结', level: 2, createdAt: 4, auto: true, childIds: ['level-1'] },
    );
    for (const m of ctx.chat.filter(m => !m.is_user)) {
        m.is_system = true;
        m.extra!.bbs_hidden = true;
    }
    const parent = await syncDaily();
    ctx.getCurrentChatId = () => 'hidden-child';
    const observe = vi.spyOn(canonical, 'synchronize');
    let view = await confirmFork(parent.branch.id, ctx.chat.length);
    const legacyObservation: canonical.HostObservation = JSON.parse(JSON.stringify(observe.mock.calls.at(-1)![1]));
    const leaf = view.memories.find(m => m.hostId === 'second-leaf')!;
    const eventId = await editEvent(lib, view, null, {
        title: '合成子分支事件', status: 'open', keywords: ['约定'], overview: '已整理的概要', summarized: [leaf.id],
    }, { memory: leaf.id, active: true, kind: 'progress' });
    view = await syncDaily();
    const eventRows = () => Promise.all((['event_chains', 'event_revisions', 'event_memberships', 'event_progress'] as const).map(s => lib.all(s)));
    const recordsBefore = await eventRows(), memoriesBefore = await lib.all('memory_revisions');
    expect(buildHistoryInjectionText()).toContain('最高层剧情总结');
    // Persist the previous adapter's wrong observation, as an already affected installation would.
    delete ctx.chat[1].extra!.bbs_hidden;
    legacyObservation.messages[1].role = 'system';
    await canonical.synchronize(lib, legacyObservation);
    const broken = await capture(lib, view.branch.id);
    const brokenStates = await statuses(lib, broken);
    expect([...brokenStates.values()].filter(state => state === 'needs_review')).toHaveLength(3);
    expect(brokenStates.get(leaf.id)).toBe('valid');
    expect(await eventView(lib, broken)).toMatchObject({ storedCount: 1, cards: [{ needsReview: false, blocked: false }] });
    const revisionCount = (await lib.all('source_revisions')).length;
    dispose?.(); dispose = bindDaily();
    const recovered = await syncDaily();
    expect(recovered.branch.id).toBe(view.branch.id);
    expect(recovered.refs).toEqual(view.refs); // reselect original revisions; never forge compatibility
    expect(dailyState.review).toBe(0);
    const events = await eventView(lib, recovered);
    expect(events.cards).toHaveLength(1);
    expect(events.cards[0]).toMatchObject({ chain: { id: eventId }, meta: { overview: '已整理的概要' }, members: [{ memory: leaf.id }] });
    expect(selectInjectionNodes(memory.summaries, ctx.chat).map(n => n.id)).toEqual(['level-2']);
    const history = buildHistoryInjectionText();
    expect(history).toContain('最高层剧情总结');
    expect(history).not.toContain('第二条摘要');
    expect(history).not.toContain('一级压缩');
    expect(await eventRows()).toEqual(recordsBefore);
    expect(await lib.all('memory_revisions')).toEqual(memoriesBefore);
    expect(await lib.all('source_revisions')).toHaveLength(revisionCount - 1); // Unpinned transient role descriptor is reclaimed.
    expect(await lib.all('reviews')).toEqual([]);
    expect(await capture(lib, parent.branch.id)).toEqual(parent);
    // Fixing visibility must still reject an actual later source edit.
    ctx.chat[1].mes += '真正改写剧情';
    invalidateDaily();
    const edited = await syncDaily();
    expect(dailyState.review).toBe(2);
    expect(edited.memories.map(m => m.hostId).sort()).toEqual(['level-1', 'level-2', 'second-leaf']);
    expect(await eventView(lib, edited)).toMatchObject({ storedCount: 1, cards: [{ needsReview: false, members: [{ memory: leaf.id }] }] });
    expect(buildHistoryInjectionText()).not.toContain('最高层剧情总结');
});


test('legacy first archive as system requires explicit repair and restores original events and L2 across reload', async () => {
    ctx.chat.push(message(true, '第二问'), message(false, '第二段正文'));
    ctx.chat[3].extra!.bbs_leaf = { id: 'second-leaf', text: '第二条摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
    memory.summaries.push(
        { id: 'level-1', text: '一级压缩', level: 1, createdAt: 3, auto: true, childIds: ['legacy-leaf', 'second-leaf'] },
        { id: 'level-2', text: '最高层剧情总结', level: 2, createdAt: 4, auto: true, childIds: ['level-1'] },
    );
    ctx.chat.forEach(m => { m.is_system = true; });
    const synchronize = canonical.synchronize;
    vi.spyOn(canonical, 'synchronize').mockImplementationOnce((library, observation) => synchronize(library, {
        ...observation, messages: observation.messages.map((m, i) => i === 1 ? { ...m, role: 'system' } : m),
    }));
    const parent = await syncDaily();
    ctx.getCurrentChatId = () => 'legacy-hidden-child';
    vi.spyOn(canonical, 'synchronize').mockImplementationOnce((library, observation) => synchronize(library, {
        ...observation, messages: observation.messages.map((m, i) => i === 1 ? { ...m, role: 'system' } : m),
    }));
    let view = await confirmFork(parent.branch.id, ctx.chat.length);
    const leaf = view.memories.find(m => m.hostId === 'second-leaf')!;
    const eventId = await editEvent(lib, view, null, {
        title: '起初已误判的事件', status: 'open', keywords: ['约定'], overview: '手工整理好的概要', summarized: [leaf.id],
    }, { memory: leaf.id, active: true, kind: 'progress' });
    const unchangedStores = ['source_revisions', 'memory_revisions', 'event_chains', 'event_revisions', 'event_memberships', 'event_progress', 'reviews'] as const;
    dispose?.(); dispose = bindDaily();
    view = await syncDaily();
    expect(dailyState.review).toBe(3);
    expect(await eventView(lib, view)).toMatchObject({ storedCount: 1, cards: [{ needsReview: false, blocked: false }] });
    expect(buildHistoryInjectionText()).not.toContain('最高层剧情总结');
    const before = await Promise.all(unchangedStores.map(s => lib.all(s)));
    const transactions = vi.spyOn(lib, 'transaction');
    const candidates = await previewRoleRepairs(lib, view, hiddenRoleRepairRefs(view));
    expect(candidates.map(c => c.floor)).toEqual([1]);
    expect(transactions.mock.calls.every(([, mode]) => mode === 'readonly')).toBe(true);
    transactions.mockRestore();
    expect(dailyState.review).toBe(3); // A preview cannot approve anything.
    await confirmRoleRepairs(lib, view, candidates, () => true);
    view = await syncDaily();
    expect(dailyState.review).toBe(0);
    expect((await eventView(lib, view)).cards[0]).toMatchObject({ chain: { id: eventId }, meta: { overview: '手工整理好的概要' }, members: [{ memory: leaf.id }] });
    expect(selectInjectionNodes(memory.summaries, ctx.chat).map(n => n.id)).toEqual(['level-2']);
    expect(buildHistoryInjectionText()).toContain('最高层剧情总结');
    expect(await Promise.all(unchangedStores.map(s => lib.all(s)))).toEqual(before);
    expect(await capture(lib, parent.branch.id)).toEqual(parent);
    expect(await previewRoleRepairs(lib, view, hiddenRoleRepairRefs(view))).toEqual([]);
    dispose?.(); dispose = bindDaily();
    expect((await syncDaily()).branch.sourceRoleRepairs).toHaveLength(1);
    expect(dailyState.review).toBe(0);
    const pack = await exportLibrary(lib);
    expect(pack.version).toBe(18);
    const restored = await restoreLibrary(pack);
    lib = restored;
    dispose?.(); dispose = bindDaily();
    view = await syncDaily();
    expect(dailyState.review).toBe(0);
    expect((await eventView(lib, view)).cards[0].chain.id).toBe(eventId);
    expect(selectInjectionNodes(memory.summaries, ctx.chat).map(n => n.id)).toEqual(['level-2']);
    ctx.chat[1].mes += '真正改写';
    invalidateDaily(); view = await syncDaily();
    expect(dailyState.review).toBe(2);
    expect(view.memories.map(m => m.hostId).sort()).toEqual(['level-1', 'level-2', 'second-leaf']);
    expect(await eventView(lib, view)).toMatchObject({ storedCount: 1, cards: [{ needsReview: false, members: [{ memory: leaf.id }] }] });
    expect(buildHistoryInjectionText()).not.toContain('最高层剧情总结');
});

test('repair host eligibility excludes native system, internal notices, users and changed visibility', async () => {
    const view = await syncDaily();
    ctx.chat.forEach(m => { m.is_system = true; });
    expect(hiddenRoleRepairRefs(view)).toEqual([view.refs[1]]);
    ctx.chat[1].extra!.type = 'narrator';
    expect(hiddenRoleRepairRefs(view)).toEqual([]);
    delete ctx.chat[1].extra!.type;
    ctx.chat[1].extra!.bbs_internal_notice = 'backlog';
    expect(hiddenRoleRepairRefs(view)).toEqual([]);
    delete ctx.chat[1].extra!.bbs_internal_notice;
    ctx.chat[1].is_system = false;
    expect(hiddenRoleRepairRefs(view)).toEqual([]);
});

test.each(['native', 'notice'])('real system-source changes invalidate the warm cache and in-flight evidence (%s)', async kind => {
    const view = await syncDaily(), host = hostVersion(), generation = dailyState.generation;
    const evidence = await captureSummaryEvidence([0, 1]);
    ctx.chat[1].is_system = true;
    if (kind === 'native') ctx.chat[1].extra!.type = 'narrator';
    else ctx.chat[1].extra!.bbs_internal_notice = 'backlog';
    expect(hostVersion()).not.toBe(host);
    expect(canonicalLeaves()).toEqual([]);
    expect(await dailyCurrent(view, host, generation)).toBe(false);
    expect(() => assertSummaryEvidence(evidence)).toThrow();
    const next = await syncDaily();
    expect(next.sources.get(next.refs[1].revision)?.role).toBe('system');
    expect(dailyState.review).toBe(1);
    expect(await lib.all('reviews')).toEqual([]);
});
test('host write failure stays pending and retries the unsaved message markers', async () => {
    vi.mocked(ctx.saveChat).mockRejectedValueOnce(new Error('host save failed'));
    await expect(syncDaily()).rejects.toThrow('host save failed');
    expect(dailyState.pending).toBe(true);
    expect(await lib.all('source_messages')).toHaveLength(0);
    await syncDaily();
    expect(ctx.saveChat).toHaveBeenCalledTimes(2);
    expect(dailyState.pending).toBe(false);
});
test('canonical failure after host success keeps persistent pending and retries without duplicate source objects', async () => {
    const spy = vi.spyOn(canonical, 'synchronize');
    spy.mockRejectedValueOnce(new Error('canonical unavailable'));
    await expect(syncDaily()).rejects.toThrow('canonical unavailable');
    expect(dailyState.pending).toBe(true);
    expect((ctx.chatMetadata.mnemosyne_archive_v1 as any).status).toBe('pending');
    spy.mockRestore();
    await syncDaily();
    expect(await lib.all('source_messages')).toHaveLength(2);
    expect(ctx.saveChat).toHaveBeenCalledTimes(2);
});
test('an old-floor edit invalidates recalled material before synchronization', async () => {
    const view = await syncDaily(), host = hostVersion(), generation = dailyState.generation;
    expect(canonicalLeaves()).toHaveLength(1);
    ctx.chat[1].mes = '编辑后的正文';
    invalidateDaily();
    expect(canonicalLeaves()).toHaveLength(0);
    expect(await dailyCurrent(view, host, generation)).toBe(false);
    await syncDaily();
    expect(canonicalLeaves()).toHaveLength(0);
    expect(dailyState.review).toBe(0);
    expect(await lib.get('memory_revisions', view.memories[0].id)).toBeUndefined();
});
test('copied binding requires explicit intent and a proven fixed-prefix fork retains source identities', async () => {
    const parent = await syncDaily();
    ctx.getCurrentChatId = () => 'forked-chat';
    invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('明确选择');
    expect(dailyState.conflict).toBe(true);
    const fork = await confirmFork(parent.branch.id, 2);
    expect(fork.branch.id).not.toBe(parent.branch.id);
    expect(fork.branch.story).toBe(parent.branch.story);
    expect(fork.refs).toEqual(parent.refs);
});
test('summary evidence is actual source refs; extension-authored sidecars do not forge generation provenance', async () => {
    const before = await syncDaily();
    const evidence = await captureSummaryEvidence([0, 1]);
    assertSummaryEvidence(evidence);
    ctx.chat[1].extra!.bbs_leaf!.text = '新摘要';
    ctx.chat[1].mes += '\n<bbs_items>程序写入的合成旁注</bbs_items>';
    attachSummaryEvidence(ctx.chat, 1, evidence, [0, 1]);
    const view = await syncDaily();
    const summary = view.memories[0];
    expect(summary.inputRefs).toEqual(before.refs);
    expect(view.refs[1].revision).not.toBe(before.refs[1].revision);
    expect((await statuses(lib, view)).get(summary.id)).toBe('valid');
    ctx.chat[0].mes = '用户编辑了实际输入';
    invalidateDaily();
    const changed = await syncDaily();
    expect(changed.memories).toEqual([]);
    expect(await lib.get('memory_revisions', summary.id)).toBeUndefined();
});
test('late summary evidence rejects a changed host before overwriting its leaf', async () => {
    await syncDaily();
    const evidence = await captureSummaryEvidence([0, 1]);
    ctx.chat[1].mes = '请求期间修改';
    expect(() => assertSummaryEvidence(evidence)).toThrow('正文已改变');
    expect(ctx.chat[1].extra!.bbs_leaf!.text).toBe('合成旧摘要');
});
test('one batch stores each L0 own inputs and does not persist historical summary context as dependencies', async () => {
    ctx.chat.push(message(true, '第二轮问题'), message(false, '第二轮答复'));
    ctx.chat[3].extra!.bbs_leaf = { id: 'batch-second', text: '第二轮摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
    const before = await syncDaily();
    const evidence = await captureSummaryEvidence([0, 1, 2, 3], ['legacy-leaf']);
    attachSummaryEvidence(ctx.chat, 1, evidence, [0, 1]);
    attachSummaryEvidence(ctx.chat, 3, evidence, [2, 3]);
    const archived = await syncDaily();
    const first = archived.memories.find(m => m.hostId === 'legacy-leaf')!;
    const second = archived.memories.find(m => m.hostId === 'batch-second')!;
    expect(first.inputRefs).toEqual(before.refs.slice(0, 2));
    expect(second.inputRefs).toEqual(before.refs.slice(2, 4));
    expect(first.dependencies).toEqual([]); expect(second.dependencies).toEqual([]);
    ctx.chat[0].mes += ' 第一轮修订'; invalidateDaily();
    const changed = await legacyReviewFixture(), validity = await statuses(lib, changed);
    expect(validity.get(first.id)).toBe('needs_review');
    expect(validity.get(second.id)).toBe('valid');
    expect(changed.memories.find(m => m.id === second.id)).toEqual(second);
});
test('nonstandard message groups are archived without fabricated User/Assistant coverage', async () => {
    ctx.chat[0].is_user = false;
    await syncDaily();
    const evidence = await captureSummaryEvidence([0, 1]);
    attachSummaryEvidence(ctx.chat, 1, evidence, [0, 1]);
    const view = await syncDaily();
    expect(view.memories[0].inputRefs).toHaveLength(2);
    expect(view.memories[0].coverage).toHaveLength(0);
});

test('retired higher summaries can be rebuilt once from the changed current children', async () => {
  ctx.chat.push(message(true,'第二问'),message(false,'第二段正文'));
  ctx.chat[3].extra!.bbs_leaf={id:'second-leaf',text:'第二条摘要',delta:{},createdAt:2,v:1,swipe:0};
  memory.summaries.push({id:'high',text:'旧高层摘要',level:1,createdAt:1,auto:true,childIds:['legacy-leaf','second-leaf']});
  await syncDaily();
  ctx.chat[1].extra!.bbs_leaf!.text='修改后的下级';
  expect(invalidateSummaryAncestors('legacy-leaf')).toBe(0);
  invalidateDaily();await syncDaily();let view=await legacyRetiredHigherFixture(['high']);
  expect(view.memories.find(m=>m.hostId==='high')).toBeUndefined();
  vi.spyOn(api,'engineActiveHere').mockReturnValue(true);vi.spyOn(api,'getChannelForTask').mockReturnValue(null);
  vi.spyOn(client,'mainApiAvailable').mockReturnValue(true);vi.spyOn(client,'requestViaMainApi').mockResolvedValue('{"summary":"重建后的高层摘要"}');
  api.apiSettings.summarySuccessPreviewEnabled = true;
  await regenerateHigherSummary('high');
  expect(vi.mocked(client.requestViaMainApi).mock.calls[0][0][0]).toEqual({ role: 'system', content: JAILBREAK_PROMPT });
  api.apiSettings.summarySuccessPreviewEnabled = false;
  expect(memory.summaries.find(s => s.id === 'high')!.text).toBe('旧高层摘要');
  expect(summaryResponses[0].attempts.at(-1)?.kind).toBe('ready');
  await recoverSummaryResponse(summaryResponses[0], summaryResponses[0].attempts.at(-1)!.raw!);
  view=await syncDaily();
  const high=view.memories.find(m=>m.hostId==='high')!;
  expect(high.content).toBe('重建后的高层摘要');expect((await statuses(lib,view)).get(high.id)).toBe('valid');
  expect(client.requestViaMainApi).toHaveBeenCalledTimes(1);expect(memory.summaries).toHaveLength(1);
});

test.each(['review', 'retired'] as const)('L1→L2 with a %s parent checks before sending and confirms just that subtree', async mode => {
    const { editLeafAt } = await import('@/memory/apply');
    ctx.chat.push(message(true, '第二问'), message(false, '第二答'));
    ctx.chat[3].extra!.bbs_leaf = { id: 'second', text: '第二楼摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
    memory.summaries.push(
        { id: 'first-L1', text: '第一段的原总结', level: 1, createdAt: 3, auto: true, childIds: ['legacy-leaf'] },
        { id: 'second-L1', text: '第二段的原总结', level: 1, createdAt: 4, auto: true, childIds: ['second'] },
    );
    await syncDaily();
    if (mode === 'review') expect(editLeafAt(1, '已校对的第一楼', '', '')).toBe(true);
    else ctx.chat[1].extra!.bbs_leaf!.text = '旧版手改第一楼';
    const before = mode === 'retired' ? await legacyRetiredHigherFixture(['first-L1']) : await syncDaily();
    const states = await statuses(lib, before);
    expect(before.memories.filter(m => m.level === 0).every(m => states.get(m.id) === 'valid')).toBe(true);
    const prior = before.memories.find(m => m.hostId === 'first-L1');
    expect(prior && states.get(prior.id)).toBe(mode === 'review' ? 'needs_rebuild' : undefined);
    const stable = before.memories.find(m => m.hostId === 'second-L1')!;
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    const send = vi.spyOn(client, 'requestViaMainApi').mockResolvedValue('{"summary":"两段合并的总结"}');
    api.apiSettings.summarySuccessPreviewEnabled = false;
    const ids = ['first-L1', 'second-L1'];
    expect((await summarizeSelected(ids)).error).toContain('L1（#1）');
    expect(send).not.toHaveBeenCalled();
    expect((await summarizeSelected(ids, async () => false)).error).toContain('已取消');
    expect((await capture(lib, before.branch.id)).branch).toEqual(before.branch);
    expect(send).not.toHaveBeenCalled();
    const confirm = vi.fn(async (nodes: readonly { id: string }[]) => {
        expect(nodes.map(n => n.id)).toEqual(['first-L1']); return true;
    });
    if (mode === 'review') expect(await summarizeSelected(ids, confirm)).toEqual({ made: 1 });
    else {
        const threshold = api.apiSettings.resummaryThreshold;
        try {
            api.apiSettings.resummaryThreshold = 2;
            expect(await resummarizeNow(confirm)).toBe(1);
        } finally { api.apiSettings.resummaryThreshold = threshold; }
    }
    expect(confirm).toHaveBeenCalledTimes(1);
    const after = await syncDaily();
    expect(send).toHaveBeenCalledTimes(1);
    expect(after.memories.find(m => m.hostId === 'second-L1')).toEqual(stable);
    const kept = after.memories.find(m => m.hostId === 'first-L1')!;
    expect(kept.content).toBe('第一段的原总结');
    if (prior) expect(kept.id).toBe(prior.id);
    expect(after.memories.find(m => m.level === 2)?.dependencies).toEqual([kept.id, stable.id]);
    expect([...(await statuses(lib, after)).values()].every(s => s === 'valid')).toBe(true);
});

test('checking a whole-view L1 batch twice reuses checked validity and does not re-read source bodies', async () => {
    memory.summaries.push({ id: 'higher', text: '已归档总结', level: 1, createdAt: 3, auto: true, childIds: ['legacy-leaf'] });
    await syncDaily();
    const status = vi.spyOn(canonical, 'statuses'), reads = vi.spyOn(Transaction.prototype, 'rawGet');
    const synchronize = vi.spyOn(canonical, 'synchronize');
    for (let i = 0; i < 2; i++) expect((await captureSummaryEvidence([], ['higher']))?.allowedDependencies).toEqual(['higher']);
    expect(status).not.toHaveBeenCalled(); expect(synchronize).not.toHaveBeenCalled();
    expect(reads.mock.calls.some(([store]) => store === 'source_bodies' || store === 'memory_revisions')).toBe(false);
});

test('confirming higher merge sources cannot approve a missing leaf or leave a partial repair', async () => {
    ctx.chat.push(message(true, '第二问'), message(false, '第二答'));
    ctx.chat[3].extra!.bbs_leaf = { id: 'second', text: '第二摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
    memory.summaries.push(
        { id: 'first', text: '第一段', level: 1, createdAt: 3, auto: true, childIds: ['legacy-leaf'] },
        { id: 'next', text: '第二段', level: 1, createdAt: 4, auto: true, childIds: ['second'] });
    await syncDaily();
    ctx.chat[1].extra!.bbs_leaf!.text = '旧版手改';
    ctx.chat[3].mes = '另一条回复';
    const before = await syncDaily();
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    const send = vi.spyOn(client, 'requestViaMainApi');
    expect((await summarizeSelected(['first', 'next'], async () => true)).error).toContain('下级摘要');
    expect((await capture(lib, before.branch.id)).selection).toEqual(before.selection);
    expect(send).not.toHaveBeenCalled();
});

test('manual summary saves retain event prose and reviewable higher summaries without changing current bodies', async () => {
    const { editLeafAt } = await import('@/memory/apply');
    memory.summaries.push({ id: 'manual-parent', text: '旧上层摘要', level: 1, createdAt: 1, auto: true, childIds: ['legacy-leaf'] });
    let view = await syncDaily();
    const refs = view.refs, body = ctx.chat[1].mes;
    const source = view.memories.find(m => m.hostId === 'legacy-leaf')!;
    const event = await editEvent(lib, view, null, { title: '人工修改前的事件', status: 'open', keywords: [],
        overview: '依据旧摘要生成的概要', summarized: [source.id] }, { memory: source.id, active: true, kind: 'progress' });
    for (const text of ['手动改正摘要错别字', '再次手动调整摘要内容']) {
        expect(editLeafAt(1, text, '', '')).toBe(true);
        view = await syncDaily();
        expect(view.refs).toEqual(refs); expect(ctx.chat[1].mes).toBe(body);
        expect(view.memories).toHaveLength(2); expect(view.memories[0].content).toBe(text);
        const validity = await statuses(lib, view);
        expect(validity.get(view.memories[0].id)).toBe('valid');
        expect(validity.get(view.memories[1].id)).toBe('needs_rebuild');
        // The higher summary still depends on the original. Unreferenced intermediate edits are retired.
        expect(await lib.all('memory_revisions', 'branch', view.branch.id)).toHaveLength(3);
        expect(await lib.all('memory_views', 'branch', view.branch.id)).toHaveLength(1);
        expect(await lib.all('memory_selection_nodes')).toHaveLength(1);
        const card = (await eventView(lib, view)).cards.find(c => c.chain.id === event)!;
        expect(card.meta.overview).toBe('依据旧摘要生成的概要'); expect(card.needsReview).toBe(false);
        expect(card.members.map(m => m.memory)).toEqual([view.memories[0].id]);
        expect(await lib.all('event_processing_receipts', 'branch', view.branch.id)).toEqual([]);
        expect((await syncDaily()).memories[0].id).toBe(view.memories[0].id);

    }
    const restored = await restoreLibrary(await exportLibrary(lib), false);
    try { expect((await capture(restored, view.branch.id)).memories).toEqual(view.memories); }
    finally { restored.close(); }
});

test('unchanged refresh and lightweight page scope do not resave or scan sources/summaries', async () => {
    const bridge = await import('./bridge');
    await syncDaily();
    const all = vi.spyOn(lib, 'all'), transaction = vi.spyOn(lib, 'transaction');
    const rows = vi.spyOn(Transaction.prototype, 'all');
    vi.mocked(ctx.saveChat).mockClear(); vi.mocked(ctx.saveMetadata).mockClear();
    expect((await bridge.dailyBranch())?.id).toBe(dailyState.branch);
    invalidateDaily(); // a UI-derived notification with no actual host change
    await syncDaily(); await syncDaily();
    expect(ctx.saveChat).not.toHaveBeenCalled(); expect(ctx.saveMetadata).not.toHaveBeenCalled();
    expect(all).not.toHaveBeenCalled();
    expect(transaction.mock.calls.every(([,mode]) => mode === 'readonly')).toBe(true);
    // Lightweight chain flags are checked even on warm hits (archive does not advance epoch).
    expect(rows.mock.calls.every(([store]) => store === 'event_chains')).toBe(true);
});

test.each([false,true])('one native summary call also fills tables and enters current-state injection (custom=%s)', async custom => {
    const { newTable, saveTable } = await import('./tables');
    const { refreshDailyTables, dailyTableText } = await import('./bridge');
    const { runSummary, engineState } = await import('@/memory/engine');
    const { buildStateInjectionText } = await import('@/memory/inject');
    const { flushLeavesNow } = await import('@/memory/store');
    const view = await syncDaily(), def = newTable(view, '同次调用合成表');
    def.columns = [{ id:'name',name:'名称',type:'text',mode:'lock',description:'事项名',prompt:'从本轮正文提取' }];
    await saveTable(lib,view,def); await refreshDailyTables();
    ctx.name1='User';ctx.name2='Character';ctx.saveMetadataDebounced=vi.fn();
    const oldMode=api.apiSettings.summaryOnlyMode, oldPrompt=api.apiSettings.prompts.summary;
    api.apiSettings.summaryOnlyMode=false;api.apiSettings.prompts.summary=custom?'CUSTOM {{content}}':'';
    vi.spyOn(api,'engineActiveHere').mockReturnValue(true);vi.spyOn(api,'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client,'mainApiAvailable').mockReturnValue(true);
    const request=vi.spyOn(client,'requestViaMainApi').mockResolvedValue(JSON.stringify({summary:'本轮摘要与表格',customTables:[{table_id:def.id,add:[{name:'玉佩约定'}],update:[]}]}));
    try {
        await runSummary(1,{checkResummary:false});
        expect(engineState.lastError).toBe(''); expect(request).toHaveBeenCalledTimes(1);
        const messages=request.mock.calls[0][0];
        expect(messages.map(m=>m.content).join('\n')).toContain('从本轮正文提取');
        expect(messages.map(m=>m.content).join('\n')).toContain('customTables');
        expect(ctx.chat[1].extra?.bbs_leaf?.text).toBe('本轮摘要与表格');
        expect(JSON.stringify(ctx.chat[1].extra?.bbs_leaf?.delta)).not.toContain('customTables');
        await syncDaily();await syncDaily();
        expect(await lib.all('custom_table_rows')).toHaveLength(1);expect(await lib.all('table_receipts')).toHaveLength(1);
        expect(dailyTableText()).toContain('玉佩约定');expect(buildStateInjectionText()).toContain('玉佩约定');
    } finally {api.apiSettings.summaryOnlyMode=oldMode;api.apiSettings.prompts.summary=oldPrompt;flushLeavesNow();}
});

test('table injection and summary input retain rows after source tags change, including cached table refresh', async () => {
    const { newTable, saveTable, applyRows } = await import('./tables');
    const { prepareSummaryTables } = await import('./summary-tables');
    const { buildStateInjectionText } = await import('@/memory/inject');
    const view = await syncDaily(), def = newTable(view, '来源标签测试');
    def.columns = [{ id: 'key', name: '名称', type: 'text', mode: 'replace', description: '' }];
    await saveTable(lib, view, def);
    let current = await capture(lib, view.branch.id);
    let stored = (await lib.get<typeof def>('custom_table_defs', def.id))!;
    await applyRows(lib, current, stored, [{ row_id: null, values: { key: 'S-002' } }], true, [view.memories[0].id]);
    await bridge.refreshDailyTables();
    expect(bridge.dailyTableText()).toContain('S-002');
    const oldMode = api.apiSettings.summaryOnlyMode;
    api.apiSettings.summaryOnlyMode = false;
    try {
        ctx.chat[1].extra!.bbs_leaf!.tags = { version: 1, planIds: [], eventIds: [], participants: ['合成角色'] };
        current = await syncDaily();
        expect(current.memories[0].id).not.toBe(view.memories[0].id);
        expect(current.memories[0].content).toBe(view.memories[0].content);
        expect(bridge.dailyTableText()).toContain('S-002');
        expect(buildStateInjectionText()).toContain('S-002');
        expect((await prepareSummaryTables(current, ctx.chat, [1]))?.user).toContain('S-002');

        stored = (await lib.get<typeof def>('custom_table_defs', def.id))!;
        await applyRows(lib, current, stored, [{ row_id: null, values: { key: 'S-001' } }], false);
        await bridge.refreshDailyTables();
        const text = bridge.dailyTableText();
        expect(text).toContain('S-002');
        expect(text.indexOf('S-001')).toBeLessThan(text.indexOf('S-002'));
        const reads = vi.spyOn(lib, 'transaction');
        for (let i = 0; i < 20; i++) expect(buildStateInjectionText()).toContain('S-002');
        expect(reads).not.toHaveBeenCalled();
    } finally { api.apiSettings.summaryOnlyMode = oldMode; }
});

test.each(['legacy', 'generated-sidecar'] as const)('manual wording corrections retain committed table rows and untouched body annotations (%s)', async kind => {
    const { newTable, saveTable, applyRows, readTables, allowedTableSources, renderTableState } = await import('./tables');
    const { prepareSummaryTables } = await import('./summary-tables');
    const { editLeafAt } = await import('@/memory/apply');
    const { flushLeavesNow } = await import('@/memory/store');
    const { buildStateInjectionText } = await import('@/memory/inject');
    const oldMode = api.apiSettings.summaryOnlyMode;
    api.apiSettings.summaryOnlyMode = false;
    try {
        if (kind === 'legacy') ctx.chat[1].mes += '\n<bbs_vars>旧格式附注，保存摘要时不能改写</bbs_vars>';
        let view = await syncDaily();
        if (kind === 'generated-sidecar') {
            const evidence = await captureSummaryEvidence([0, 1]);
            ctx.chat[1].mes += '\n<bbs_vars>设定：合成值=1</bbs_vars>';
            attachSummaryEvidence(ctx.chat, 1, evidence, [1]);
            view = await syncDaily();
            expect((await lib.all<any>('reviews')).some(review => review.origin === 'generated_sidecar')).toBe(true);
        }
        const source = view.memories[0], def = newTable(view, '手改摘要来源表');
        def.columns = [{ id: 'key', name: '名称', type: 'text', mode: 'replace', description: '' },
            { id: 'detail', name: '内容', type: 'text', mode: 'replace', description: '' }];
        await saveTable(lib, view, def);
        view = await capture(lib, view.branch.id);
        let stored = (await lib.get<typeof def>('custom_table_defs', def.id))!;
        await applyRows(lib, view, stored, [{ row_id: null, values: { key: 'S-002', detail: '全部单元格仍应注入' } }], true, [source.id]);
        view = await capture(lib, view.branch.id);
        stored = (await lib.get<typeof def>('custom_table_defs', def.id))!;
        await applyRows(lib, view, stored, ['S-003', 'S-001'].map(key => ({ row_id: null, values: { key } })), false);
        await bridge.refreshDailyTables();
        const beforeRows = await lib.all('custom_table_rows'), beforeTables = await lib.all('custom_table_defs');
        const history = await lib.all('table_history'), body = ctx.chat[1].mes;
        const readCounts = vi.spyOn(Transaction.prototype, 'all');
        for (const text of ['把错别字改正确', '再次调整措辞，剧情未改']) {
            expect(editLeafAt(1, text, '', '')).toBe(true);
            expect(ctx.chat[1].mes).toBe(body);
            view = await syncDaily();
            const current = view.memories.find(memory => memory.owner === source.owner)!;
            expect(current.id).not.toBe(source.id);
            expect((await statuses(lib, view)).get(current.id)).toBe('valid');
            const injected = buildStateInjectionText();
            for (const name of ['S-001', 'S-002', 'S-003', '全部单元格仍应注入']) expect(injected).toContain(name);
            expect(injected.indexOf('S-001')).toBeLessThan(injected.indexOf('S-002'));
            expect(injected.indexOf('S-002')).toBeLessThan(injected.indexOf('S-003'));
            expect((await prepareSummaryTables(view, ctx.chat, [1]))?.user).toContain('全部单元格仍应注入');
        }
        expect(await lib.all('custom_table_rows')).toEqual(beforeRows);
        expect(await lib.all('custom_table_defs')).toEqual(beforeTables);
        expect(await lib.all('table_history')).toEqual(history);
        readCounts.mockClear();
        await syncDaily();
        for (let i = 0; i < 20; i++) expect(buildStateInjectionText()).toContain('S-002');
        expect(readCounts.mock.calls.filter(([store]) => ['custom_table_defs', 'custom_table_rows', 'table_history', 'memory_revisions'].includes(store))).toEqual([]);
        const restored = await restoreLibrary(await exportLibrary(lib), false);
        try {
            const savedView = await capture(restored, view.branch.id), inputs = await readTables(restored, savedView.branch);
            const allowed = await allowedTableSources(restored, savedView, inputs, await statuses(restored, savedView));
            expect(renderTableState(inputs, allowed)).toContain('全部单元格仍应注入');
            expect(await restored.all('custom_table_rows')).toEqual(beforeRows);
        } finally { restored.close(); }
    } finally { api.apiSettings.summaryOnlyMode = oldMode; flushLeavesNow(); }
});

test.each(['full', 'cached'] as const)('table source resolution cannot publish across a foreign branch advance (%s)', async mode => {
    const tables = await import('./tables');
    const view = await syncDaily(), def = tables.newTable(view, '并发来源测试');
    def.columns = [{ id: 'key', name: '名称', type: 'text', mode: 'replace', description: '' }];
    await tables.saveTable(lib, view, def);
    const current = await capture(lib, view.branch.id);
    const stored = (await lib.get<typeof def>('custom_table_defs', def.id))!;
    await tables.applyRows(lib, current, stored, [{ row_id: null, values: { key: '待发布行' } }], true, [view.memories[0].id]);
    if (mode === 'full') ctx.chat[1].extra!.bbs_leaf!.tags = { version: 1, planIds: [], eventIds: [], participants: ['角色'] };
    const other = await Library.open(lib.db.name), resolve = tables.tableInjectionProjection;
    const spy = vi.spyOn(tables, 'tableInjectionProjection').mockImplementationOnce(async (...args) => {
        const allowed = await resolve(...args);
        await other.transaction(['branches'], 'readwrite', async tx => {
            const branch = (await tx.get<typeof current.branch>('branches', current.branch.id))!;
            const advanced = { ...branch, epoch: branch.epoch + 1 };
            await tx.put('branches', advanced);
        });
        return allowed;
    });
    try {
        await expect(mode === 'full' ? syncDaily() : bridge.refreshDailyTables()).rejects.toThrow('改变');
        expect(spy).toHaveBeenCalledOnce();
        expect(bridge.dailyTableText()).not.toContain('待发布行');
    } finally { spy.mockRestore(); other.close(); }
});

test('host save failure retains a table operation, retry commits once without another model call',async()=>{
    const { newTable, saveTable, readTables, parseSummaryTables }=await import('./tables');
    const { attachTableResult }=await import('./summary-tables');
    const view=await syncDaily(),def=newTable(view,'重试表');def.columns=[{id:'key',name:'条目',type:'text',mode:'lock',description:''},{id:'v',name:'进展',type:'text',mode:'append',description:''}];
    await saveTable(lib,view,def);
    const inputs=await readTables(lib,view.branch),plan=parseSummaryTables([{table_id:def.id,add:[{key:'重试条目',v:'只追加一次'}],update:[]}],inputs,view.branch.id)!;
    attachTableResult(ctx.chat,1,plan);
    vi.mocked(ctx.saveChat).mockRejectedValueOnce(Error('合成聊天保存失败'));
    await expect(syncDaily()).rejects.toThrow('聊天保存失败');expect(await lib.all('custom_table_rows')).toHaveLength(0);
    await syncDaily();await syncDaily();expect(await lib.all('custom_table_rows')).toHaveLength(1);expect(await lib.all('table_receipts')).toHaveLength(1);
});

test('historical summary does not read current table rows and invalid source rows are not sent',async()=>{
    const { prepareSummaryTables }=await import('./summary-tables');
    const { newTable,saveTable,applyRows }=await import('./tables');
    let view=await syncDaily();const def=newTable(view,'时点表');def.columns=[{id:'v',name:'内容',type:'text',mode:'replace',description:''}];
    await saveTable(lib,view,def);view=await syncDaily();
    const stored=(await lib.get<any>('custom_table_defs',def.id))!;
    await applyRows(lib,view,stored,[{row_id:null,values:{v:'失效来源记录'}}],false,[view.memories[0].id]);
    ctx.chat.push(message(true,'新问题'),message(false,'新回复'));invalidateDaily();view=await syncDaily();
    const spy=vi.spyOn(lib,'transaction');
    expect(await prepareSummaryTables(view,ctx.chat,[1])).toBeNull();expect(spy).not.toHaveBeenCalled();spy.mockRestore();
    ctx.chat[0].mes='改写旧正文';invalidateDaily();view=await syncDaily();
    const request=await prepareSummaryTables(view,ctx.chat,[3]);expect(request).toBeNull(); // The table itself was created after the rewritten prefix and is now rolled back.
});

test('latest-floor batch puts table changes beside floors in one request',async()=>{
 const {newTable,saveTable}=await import('./tables');const {refreshDailyTables}=await import('./bridge');
 const {batchBackfill,engineState}=await import('@/memory/engine');const {flushLeavesNow}=await import('@/memory/store');
 ctx.name1='User';ctx.name2='Character';ctx.saveMetadataDebounced=vi.fn();delete ctx.chat[1].extra!.bbs_leaf;
 ctx.chat.push(message(true,'另一问'),message(false,'另一段正文'));
 const view=await syncDaily(),def=newTable(view,'批量同次表');def.columns=[{id:'v',name:'值',type:'text',mode:'replace',description:''}];
 await saveTable(lib,view,def);await refreshDailyTables();
 vi.spyOn(api,'engineActiveHere').mockReturnValue(true);vi.spyOn(api,'getChannelForTask').mockReturnValue(null);vi.spyOn(client,'mainApiAvailable').mockReturnValue(true);
 const request=vi.spyOn(client,'requestViaMainApi').mockResolvedValue(JSON.stringify({floors:[{summary:'第一条'},{summary:'第二条'}],customTables:[{table_id:def.id,add:[{v:'整批净变化'}],update:[]}]}));
 const old=api.apiSettings.batchMaxFloors;api.apiSettings.batchMaxFloors=10;
 try{
  expect(await batchBackfill({floors:[1,3]})).toMatchObject({done:2});expect(engineState.lastError).toBe('');
  expect(request).toHaveBeenCalledTimes(1);expect(request.mock.calls[0][0].map(m=>m.content).join('\n')).toContain('与 floors 并列');
  await syncDaily();expect(await lib.all('custom_table_rows')).toHaveLength(1);
 }finally{api.apiSettings.batchMaxFloors=old;flushLeavesNow();}
});

test('an in-flight native summary cannot overwrite a newly edited table',async()=>{
 const {newTable,saveTable,applyRows}=await import('./tables');const {refreshDailyTables}=await import('./bridge');
 const {runSummary,engineState}=await import('@/memory/engine');const {flushLeavesNow}=await import('@/memory/store');
 ctx.name1='User';ctx.name2='Character';ctx.saveMetadataDebounced=vi.fn();
 const view=await syncDaily(),def=newTable(view,'冲突表');def.columns=[{id:'v',name:'值',type:'text',mode:'replace',description:''}];
 await saveTable(lib,view,def);await refreshDailyTables();
 vi.spyOn(api,'engineActiveHere').mockReturnValue(true);vi.spyOn(api,'getChannelForTask').mockReturnValue(null);vi.spyOn(client,'mainApiAvailable').mockReturnValue(true);
 vi.spyOn(client,'requestViaMainApi').mockImplementationOnce(async()=>{
  const current=await capture(lib,view.branch.id),stored=(await lib.get<any>('custom_table_defs',def.id))!;
  await applyRows(lib,current,stored,[{row_id:null,values:{v:'用户刚保存'}}],false);
  return JSON.stringify({summary:'迟到摘要',customTables:[{table_id:def.id,add:[{v:'迟到 AI 值'}],update:[]}]});
 });
 await runSummary(1,{checkResummary:false});expect(engineState.lastError).toContain('已改变');
 expect(ctx.chat[1].extra?.bbs_leaf?.text).toBe('合成旧摘要');expect((await lib.all<any>('custom_table_rows')).map(r=>r.values.v)).toEqual(['用户刚保存']);flushLeavesNow();
});


test('regenerating a historical leaf clears its superseded failed table request, even with identical text',async()=>{
 const {newTable,saveTable,readTables,parseSummaryTables,applyRows}=await import('./tables');
 const {attachTableResult,TABLE_OUTPUT_KEY}=await import('./summary-tables');
 const view=await syncDaily(),def=newTable(view,'失败后重摘表');def.columns=[{id:'key',name:'条目',type:'text',mode:'lock',description:''},{id:'v',name:'值',type:'text',mode:'append',description:''}];
 await saveTable(lib,view,def);
 const plan=parseSummaryTables([{table_id:def.id,add:[{key:'旧请求行',v:'旧请求'}],update:[]}],await readTables(lib,view.branch),view.branch.id)!;
 attachTableResult(ctx.chat,1,plan);
 const current=await capture(lib,view.branch.id),stored=(await lib.get<any>('custom_table_defs',def.id))!;
 await applyRows(lib,current,stored,[{row_id:null,values:{key:'人工行',v:'后续人工值'}}],false);
 await syncDaily();expect(dailyState.tableError).toContain('#1 楼');
 const receipts=await lib.all('table_receipts');
 attachTableResult(ctx.chat,1,null); // Same-text historical regeneration has no current table request.
 await syncDaily();expect(dailyState.tableError).toBe('');expect(ctx.chat[1].extra?.[TABLE_OUTPUT_KEY]).toBeUndefined();
 expect(await lib.all('table_receipts')).toEqual(receipts);expect((await lib.all<any>('custom_table_rows'))[0].values.v).toBe('后续人工值');
});

test('branch dropdown uses archived chat names, prioritizes source and reads metadata only', async () => {
    const parent = await syncDaily();
    ctx.getCurrentChatId = () => 'forked-chat';
    invalidateDaily();
    const bindings = await lib.all<any>('host_bindings');
    await lib.transaction(['host_bindings'], 'readwrite', async tx => {
        await tx.put('host_bindings', { ...bindings[0], id: 'foreign', scope: JSON.stringify(['other.png', '其他角色']) });
        await tx.put('host_bindings', { ...bindings[0], id: 'broken', branch: 'missing', scope: JSON.stringify(['synthetic.png', '失效聊天']) });
        await tx.put('host_bindings', { ...bindings[0], id: 'malformed', scope: 'not-json' });
    });
    const spy = vi.spyOn(lib, 'transaction');
    const options = await dailyBranchChoices();
    expect(options).toEqual([{ value: parent.branch.id, label: 'synthetic · 2 条消息 · 当前聊天的来源', inherited: true, length: 2, suggested: 2 }]);
    expect(spy.mock.calls.every(([stores, mode]) => mode === 'readonly' && stores.every(s => ['host_bindings', 'branches', 'history_snapshots'].includes(s)))).toBe(true);
});
test('branch dropdown discards results when chat switches during read', async () => {
    await syncDaily();
    ctx.getCurrentChatId = () => 'forked-chat';
    invalidateDaily();
    const original = lib.transaction.bind(lib);
    vi.spyOn(lib, 'transaction').mockImplementationOnce(async (...args) => {
        const result = await original(...args);
        ctx.getCurrentChatId = () => 'another-chat';
        return result;
    });
    await expect(dailyBranchChoices()).rejects.toThrow('聊天已切换');
});
test('named fork rejects changed text or missing identity without altering parent', async () => {
    const parent = await syncDaily();
    ctx.getCurrentChatId = () => 'forked-chat';
    invalidateDaily();
    const option = (await dailyBranchChoices())[0];
    ctx.chat[1].mes = '不同正文';
    await expect(confirmFork(option.value, 2)).rejects.toThrow('#1 分叉前缀身份或正文不匹配：正文不同；前 1 条已匹配');
    ctx.chat[1].mes = '合成答复';
    delete ctx.chat[1].extra!.mnemosyne_message_v1;
    await expect(confirmFork(option.value, 2)).rejects.toThrow('#1 分叉前缀身份或正文不匹配：消息身份不同或缺失；前 1 条已匹配');
    expect((await capture(lib, parent.branch.id)).refs).toEqual(parent.refs);
    expect(await lib.all('branches')).toHaveLength(1);
});

test('both legacy branches can need review independently; shared parent prefix does not establish child archive identity', async () => {
    ctx.chat[1].is_system = true;
    const synchronize = canonical.synchronize;
    const legacyOnce = () => vi.spyOn(canonical, 'synchronize').mockImplementationOnce((library, observation) => synchronize(library, {
        ...observation, messages: observation.messages.map((m, i) => i === 1 ? { ...m, role: 'system' } : m),
    }));
    legacyOnce();
    const parent = await syncDaily();
    await editEvent(lib, parent, null, { title: '父档案事件', status: 'open', keywords: [] }, { memory: parent.memories[0].id, active: true, kind: 'progress' });
    const parentChat = JSON.parse(JSON.stringify(ctx.chat));
    const parentMeta = JSON.parse(JSON.stringify(ctx.chatMetadata));
    ctx.getCurrentChatId = () => 'original-child';
    ctx.chat.push(message(true, '子路线问题'), message(false, '子路线答复'));
    invalidateDaily();
    legacyOnce();
    let child = await confirmFork(parent.branch.id, 2);
    await editEvent(lib, child, null, { title: '子档案事件', status: 'open', keywords: [] }, { memory: child.memories[0].id, active: true, kind: 'progress' });
    const childChat = JSON.parse(JSON.stringify(ctx.chat));
    const childMeta = JSON.parse(JSON.stringify(ctx.chatMetadata));
    const parentBefore = await capture(lib, parent.branch.id);
    child = await syncDaily(); // Staying on the child reuses its already archived, internally consistent view.
    expect(dailyState.review).toBe(0);
    expect((await eventView(lib, child)).cards.map(c => c.meta.title)).toContain('子档案事件');
    const warmChild = await capture(lib, child.branch.id);
    ctx.chat = JSON.parse(JSON.stringify(parentChat)); ctx.chatMetadata = JSON.parse(JSON.stringify(parentMeta)); ctx.getCurrentChatId = () => 'synthetic';
    invalidateDaily();
    const parentNow = await syncDaily();
    expect(dailyState.review).toBe(1);
    expect(parentNow.refs[1].revision).not.toBe(parentBefore.refs[1].revision);
    expect(await capture(lib, child.branch.id)).toEqual(warmChild); // Visiting the parent did not publish a child head.
    ctx.chat = JSON.parse(JSON.stringify(childChat)); ctx.chatMetadata = JSON.parse(JSON.stringify(childMeta)); ctx.getCurrentChatId = () => 'original-child';
    invalidateDaily();
    child = await syncDaily();
    expect(dailyState.review).toBe(1);
    expect(await capture(lib, parent.branch.id)).toEqual(parentNow); // Returning to the child did not publish a parent head.
    expect(await eventView(lib, child)).toMatchObject({ storedCount: 2, cards: [{ blocked: true }, { blocked: true }] });
    const childBefore = await capture(lib, child.branch.id);
    ctx.chat = JSON.parse(JSON.stringify(parentChat)); ctx.chatMetadata = JSON.parse(JSON.stringify(parentMeta)); ctx.getCurrentChatId = () => 'synthetic';
    invalidateDaily();
    expect((await syncDaily()).branch.id).toBe(parent.branch.id);
    expect(dailyState.review).toBe(1); // The next visit retains the parent's own review state.
    expect(await capture(lib, child.branch.id)).toEqual(childBefore);
    expect(await eventView(lib, parentNow)).toMatchObject({ storedCount: 1, cards: [{ blocked: true }] });
    const originalEvents = (await exportLibrary(lib)).data.event_chains;
    for (const name of ['copy-a', 'copy-b']) {
        ctx.chat = JSON.parse(JSON.stringify(childChat));
        ctx.chatMetadata = JSON.parse(JSON.stringify(childMeta));
        ctx.getCurrentChatId = () => name;
        // The divergent suffix has identical text but different host identity.
        ctx.chat[2].extra!.mnemosyne_message_v1 = `${name}-different-message`;
        invalidateDaily();
        const before = (await exportLibrary(lib)).data;
        await expect(confirmFork(child.branch.id, 4)).rejects.toThrow('#2 分叉前缀身份或正文不匹配：消息身份不同或缺失；前 2 条已匹配');
        await expect(previewArchiveReconnect(child.branch.id)).rejects.toThrow('#2 消息身份或正文与原档案不一致：消息身份不同或缺失');
        expect((await exportLibrary(lib)).data).toEqual(before);
        const copy = await confirmFork(parent.branch.id, 2);
        expect(copy.branch.id).not.toBe(parent.branch.id);
        expect(copy.branch.id).not.toBe(child.branch.id);
        expect(await eventView(lib, copy)).toMatchObject({ storedCount: 0, cards: [] });
    }
    expect((await exportLibrary(lib)).data.event_chains).toEqual(originalEvents);
    expect(await capture(lib, parent.branch.id)).toEqual(parentNow);
    expect(await capture(lib, child.branch.id)).toEqual(childBefore);
    for (const saved of [
        { name: 'original-child', chat: childChat, metadata: childMeta, title: '子档案事件' },
        { name: 'synthetic', chat: parentChat, metadata: parentMeta, title: '父档案事件' },
    ]) {
        ctx.chat = JSON.parse(JSON.stringify(saved.chat)); ctx.chatMetadata = JSON.parse(JSON.stringify(saved.metadata)); ctx.getCurrentChatId = () => saved.name;
        invalidateDaily();
        let view = await syncDaily();
        const candidates = await previewRoleRepairs(lib, view, hiddenRoleRepairRefs(view));
        expect(candidates).toHaveLength(1);
        await confirmRoleRepairs(lib, view, candidates, () => true);
        view = await syncDaily();
        expect(dailyState.review).toBe(0);
        expect((await eventView(lib, view)).cards.map(c => c.meta.title)).toContain(saved.title);
    }
    for (const saved of [
        { name: 'original-child', chat: childChat, metadata: childMeta, title: '子档案事件' },
        { name: 'synthetic', chat: parentChat, metadata: parentMeta, title: '父档案事件' },
    ]) {
        ctx.chat = JSON.parse(JSON.stringify(saved.chat)); ctx.chatMetadata = JSON.parse(JSON.stringify(saved.metadata)); ctx.getCurrentChatId = () => saved.name;
        invalidateDaily();
        const view = await syncDaily();
        expect(dailyState.review).toBe(0);
        expect((await eventView(lib, view)).cards.map(c => c.meta.title)).toContain(saved.title);
    }
    expect((await exportLibrary(lib)).data.event_chains).toEqual(originalEvents);
});


test('stale metadata on an already bound chat can explicitly repair the same archive', async () => {
    const original = await syncDaily();
    const eventId = await editEvent(lib, original, null, { title: '保留原事件', status: 'open', keywords: [] });
    ctx.chatMetadata.mnemosyne_binding_v1 = { scope: 'unrelated-chat', branch: 'stale-branch' };
    invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('绑定已改变');
    await expect(confirmFork(original.branch.id, ctx.chat.length)).rejects.toThrow('目标聊天已绑定');
    const choices = await dailyBranchChoices(true);
    expect(choices.find(c => c.value === original.branch.id)?.label).toContain('可修复关联');
    const plan = await previewArchiveReconnect(original.branch.id);
    expect(plan.plan.displaced).toBeUndefined();
    const repaired = await reconnectArchive(plan);
    expect(repaired.branch.id).toBe(original.branch.id);
    expect(ctx.chatMetadata.mnemosyne_binding_v1).toMatchObject({ branch: original.branch.id });
    expect((await eventView(lib, repaired)).cards[0].chain.id).toBe(eventId);
    expect(await lib.all('branches')).toHaveLength(1);
    dispose?.(); dispose = bindDaily();
    expect((await syncDaily()).branch.id).toBe(original.branch.id);
});

test('same-binding repair still rejects changed identity or body', async () => {
    const original = await syncDaily();
    ctx.chat[0].mes = '其他正文';
    await expect(previewArchiveReconnect(original.branch.id)).rejects.toThrow('正文不同');
    ctx.chat[0].mes = '合成问题';
    ctx.chat[0].extra = {};
    await expect(previewArchiveReconnect(original.branch.id)).rejects.toThrow('唯一消息身份');
});


test('host-marked branch automatically inherits once and emits the requested success notice', async () => {
    const parent = await syncDaily();
    await editEvent(lib, parent, null, { title: '自动继承的事件', status: 'open', keywords: [] });
    const success = vi.fn(), error = vi.fn();
    Object.assign(window, { toastr: { success, error } });
    ctx.chatMetadata.main_chat = 'synthetic';
    ctx.getCurrentChatId = () => 'auto-child';
    invalidateDaily();
    const child = await syncDaily();
    expect(child.branch.fork?.branch).toBe(parent.branch.id);
    expect((await eventView(lib, child)).cards[0].meta.title).toBe('自动继承的事件');
    expect(success).toHaveBeenCalledWith('已成功继承synthetic档案', '柏宝书');
    await syncDaily();
    expect(success).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    expect(await lib.all('branches')).toHaveLength(2);
});

test('automatic fork with changed body stays manual, writes nothing, and failure notice is not repeated', async () => {
    await syncDaily();
    const before = await exportLibrary(lib);
    const error = vi.fn(); Object.assign(window, { toastr: { error } });
    ctx.chatMetadata.main_chat = 'synthetic';
    ctx.getCurrentChatId = () => 'bad-auto-child';
    ctx.chat[1].mes += '正文变化';
    invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('正文不匹配');
    expect(dailyState.conflict).toBe(true);
    expect(error).toHaveBeenCalledWith('档案继承失败，请手动检查。', '柏宝书');
    await expect(syncDaily()).rejects.toThrow('请手动检查');
    expect(error).toHaveBeenCalledTimes(1);
    expect((await exportLibrary(lib)).data).toEqual(before.data);
    const independent = await chooseNewStory();
    expect(independent.branch.fork).toBeNull();
});

test('automatic fork supports explicit host parent without copied binding but never guesses another character', async () => {
    const parent = await syncDaily();
    ctx.chatMetadata = { main_chat: 'synthetic' };
    ctx.getCurrentChatId = () => 'metadata-new-child';
    invalidateDaily();
    expect((await syncDaily()).branch.fork?.branch).toBe(parent.branch.id);
    ctx.chatMetadata = { main_chat: 'synthetic' };
    ctx.characters![0].avatar = 'other-character.png';
    ctx.getCurrentChatId = () => 'other-child';
    invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('来源档案不存在');
    expect(await lib.all('branches')).toHaveLength(2);
});

test('deleting the current archive clears projection and blocks automatic recreation even without host metadata', async () => {
    const current = await syncDaily();
    const plan = await previewArchiveDeletion(lib, current.branch.id);
    await deleteDailyArchive(lib, plan, () => true);
    expect(canonicalLeaves()).toEqual([]);
    ctx.chatMetadata = {};
    await expect(syncDaily()).rejects.toThrow('已手动删除');
    expect(await lib.all('branches')).toHaveLength(0);
    const rebuilt = await chooseNewStory();
    expect(rebuilt.branch.id).not.toBe(current.branch.id);
    expect(rebuilt.branch.fork).toBeNull();
});


test('chat switch during automatic fork cancels before commit and sends no result to another chat', async () => {
    await syncDaily();
    const notices = { success: vi.fn(), error: vi.fn() }; Object.assign(window, { toastr: notices });
    ctx.chatMetadata.main_chat = 'synthetic';
    ctx.getCurrentChatId = () => 'switching-auto-child';
    invalidateDaily();
    const original = canonical.forkBranch;
    vi.spyOn(canonical, 'forkBranch').mockImplementationOnce(async (...args) => {
        ctx.getCurrentChatId = () => 'unrelated-chat';
        invalidateDaily();
        return original(...args);
    });
    await expect(syncDaily()).rejects.toThrow('聊天已改变');
    expect(await lib.all('branches')).toHaveLength(1);
    expect(notices.success).not.toHaveBeenCalled(); expect(notices.error).not.toHaveBeenCalled();
});


test('automatic inheritance from an earlier floor uses the complete matching shorter prefix', async () => {
    const parent = await syncDaily();
    ctx.chat.push(message(true, '后来的问题'), message(false, '后来的回答'));
    invalidateDaily(); await syncDaily();
    ctx.chat = ctx.chat.slice(0, 2);
    ctx.chatMetadata.main_chat = 'synthetic';
    ctx.getCurrentChatId = () => 'earlier-auto-child';
    invalidateDaily();
    const child = await syncDaily();
    expect(child.branch.fork).toMatchObject({ branch: parent.branch.id, length: 2 });
    expect(child.refs).toEqual(parent.refs);
});


test('legacy review popup defaults off, later leaves reviews unchanged, and keep uses the original approval path', async () => {
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    const original = await syncDaily();
    ctx.chat[0].mes += '人工修订'; invalidateDaily(); await legacyReviewFixture();
    api.apiSettings.summaryEditPromptEnabled = false;
    await prepareSummaryEditPrompt(1); expect(summaryEditPrompt.open).toBe(false);
    api.apiSettings.summaryEditPromptEnabled = true;
    await prepareSummaryEditPrompt(); expect(summaryEditPrompt.open).toBe(false);
    await prepareSummaryEditPrompt(1);
    expect(summaryEditPrompt.open).toBe(true); expect(summaryEditPrompt.count).toBe(1);
    await resolveSummaryEdit('later');
    expect(summaryEditPrompt.open).toBe(false); expect(await lib.all('reviews')).toEqual([]);
    await prepareSummaryEditPrompt(1); await resolveSummaryEdit('keep');
    expect(summaryEditPrompt.open).toBe(false);
    const current = await syncDaily();
    const kept = current.memories.find(m => m.owner === original.memories[0].owner)!;
    expect((await statuses(lib, current)).get(kept.id)).toBe('valid');
    api.apiSettings.summaryEditPromptEnabled = false; deferSummaryEdit();
});

test('stale edit popup cannot approve a newer edit or a different chat', async () => {
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    await syncDaily(); api.apiSettings.summaryEditPromptEnabled = true;
    ctx.chat[0].mes += '一次修改'; invalidateDaily(); await legacyReviewFixture(); await prepareSummaryEditPrompt(1);
    ctx.chat[0].mes += '又一次修改'; invalidateDaily();
    await resolveSummaryEdit('keep');
    expect(summaryEditPrompt.error).toContain('已改变'); expect(await lib.all('reviews')).toEqual([]);
    await prepareSummaryEditPrompt(1); ctx.getCurrentChatId = () => 'another-chat'; invalidateDaily();
    await resolveSummaryEdit('keep'); expect(await lib.all('reviews')).toEqual([]);
    api.apiSettings.summaryEditPromptEnabled = false; deferSummaryEdit();
});

test('AI edit updates only this summary, keeps the old overview and offers a separate rewrite', async () => {
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    const request = vi.spyOn(client, 'requestViaMainApi').mockResolvedValue(JSON.stringify({
        summary: '全书已修正为二十一章', customTables: [{ invalid: true }], tags: { participants: ['无关人物'] },
    }));
    const before = await syncDaily(), memory = before.memories[0];
    const id = await editEvent(lib, before, null, { title: '章节', status: 'open', keywords: ['书'], overview: '原概要',
        summarized: [memory.id], latestProgress: undefined }, { memory: memory.id, active: true, kind: 'reference' });
    api.apiSettings.summaryEditPromptEnabled = true;
    try {
        ctx.chat[1].mes += '编辑正文'; invalidateDaily(); await legacyReviewFixture(); await prepareSummaryEditPrompt(1);
        const body = ctx.chat[1].mes, previous = structuredClone(ctx.chat[1].extra!.bbs_leaf!);
        request.mockRejectedValueOnce(new Error('合成请求失败'));
        await resolveSummaryEdit('update');
        expect(summaryEditPrompt.error).toContain('合成请求失败'); expect(ctx.chat[1].extra!.bbs_leaf).toEqual(previous);
        await resolveSummaryEdit('update');
        expect(request).toHaveBeenCalledTimes(2); expect(summaryEditPrompt.error).toBe('');
        expect(summaryEditPrompt.draft?.text).toBe('全书已修正为二十一章');
        expect(ctx.chat[1].extra!.bbs_leaf).toEqual(previous);
        expect(summaryEditPrompt.followup).toBe(false);
        await resolveSummaryEdit('keep');
        expect(summaryEditPrompt).toMatchObject({ open: true, followup: true, remainingEvents: [id] });
        const next = await syncDaily(), source = next.memories[0];
        expect(source.content).toBe('全书已修正为二十一章'); expect(source.inputRefs).toEqual(next.refs);
        expect(ctx.chat[1].mes).toBe(body); expect(ctx.chat[1].extra!.bbs_leaf).toEqual({ ...previous, text: source.content });
        expect((await eventView(lib, next)).cards[0]).toMatchObject({ needsReview: false, meta: { overview: '原概要', summarized: [source.id] } });
    } finally { api.apiSettings.summaryEditPromptEnabled = false; deferSummaryEdit(); }
});

test('edit event retires old summaries without a review popup, and chat switching cancels a queued prompt', async () => {
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    const emit = bindFinalityEvents();
    await syncDaily(); api.apiSettings.summaryEditPromptEnabled = true;
    const stopPrompt = bindSummaryEditPrompt()!;
    ctx.chat[0].mes += '正文编辑'; await emit('MESSAGE_EDITED', 0); await emit('MESSAGE_UPDATED', 0);
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(summaryEditPrompt.open).toBe(false);
    expect((await syncDaily()).memories).toEqual([]);
    await resolveSummaryEdit('later');
    await emit('MESSAGE_EDITED', 0); ctx.getCurrentChatId = () => 'switched-away'; invalidateDaily(); await emit('MESSAGE_UPDATED', 0);
    await new Promise(resolve => setTimeout(resolve, 450));
    expect(summaryEditPrompt.open).toBe(false);
    stopPrompt(); api.apiSettings.summaryEditPromptEnabled = false;
});

test('saved pending host plan is rejected after rollback and committed plan never reapplies after regrowth', async () => {
    const { newTable, saveTable, applyRows, readTables, parseSummaryTables } = await import('./tables');
    const { attachTableResult } = await import('./summary-tables');
    let view = await syncDaily();
    const def = newTable(view, '宿主回退'); def.columns = [{ id: 'v', name: '值', type: 'text', mode: 'replace', description: '' }];
    await saveTable(lib, view, def); view = await capture(lib, view.branch.id);
    await applyRows(lib, view, (await lib.get<any>('custom_table_defs', def.id))!, [{ row_id: null, values: { v: '旧值' } }], false);
    ctx.chat.push(message(true, '后来的问题'), message(false, '后来的回答'));
    invalidateDaily(); view = await syncDaily();
    let inputs = await readTables(lib, view.branch);
    const committed = parseSummaryTables([{ table_id: def.id, add: [], update: [{ row_id: inputs[0].rows[0].id, values: { v: '未来值' } }] }], inputs, view.branch.id)!;
    attachTableResult(ctx.chat, 1, committed); // Even an old-floor sidecar is committed at the current observed head.
    view = await syncDaily(); expect((await readTables(lib, view.branch))[0].rows[0].values.v).toBe('未来值');
    inputs = await readTables(lib, view.branch);
    const pending = parseSummaryTables([{ table_id: def.id, add: [], update: [{ row_id: inputs[0].rows[0].id, values: { v: '未提交未来' } }] }], inputs, view.branch.id)!;
    pending.tableHead = view.branch.tableHead;
    attachTableResult(ctx.chat, 1, pending);
    const tail = ctx.chat.splice(2); invalidateDaily(); view = await syncDaily();
    expect((await readTables(lib, view.branch))[0].rows[0].values.v).toBe('旧值');
    expect(dailyState.tableError).toContain('历史已改变');
    attachTableResult(ctx.chat, 1, committed); ctx.chat.push(...tail); invalidateDaily(); view = await syncDaily();
    expect((await readTables(lib, view.branch))[0].rows[0].values.v).toBe('旧值');
    expect((await lib.all<any>('table_receipts')).filter(r => r.id === `${committed.operation}:${def.id}`)).toHaveLength(1);
});


test('failed response reuses unchanged B source refs after an independent later floor succeeds', async () => {
    ctx.chat[1].extra = {};
    ctx.chat.push(message(true, '后续问题'), message(false, '后续答复'));
    ctx.name1 = 'User'; ctx.name2 = 'Character';
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    vi.spyOn(hostContext, 'getCheckWorldInfo').mockResolvedValue(null);
    vi.spyOn(client, 'requestViaMainApi').mockResolvedValue('broken');
    await syncDaily();
    await summarizeFloor(1);
    const record = summaryResponses[0];
    expect(record.attempts[0].raw).toBe('broken');
    vi.mocked(client.requestViaMainApi).mockResolvedValue('{"summary":"后楼成功"}');
    await summarizeFloor(3);
    if (summaryResponses[0].attempts.at(-1)?.kind === 'ready') await recoverSummaryResponse(summaryResponses[0], summaryResponses[0].attempts.at(-1)!.raw!);
    await syncDaily();
    const later = ctx.chat[3].extra?.bbs_leaf;
    expect(later?.text).toBe('后楼成功');
    await recoverSummaryResponse(record, '{"summary":"前楼修复"}');
    const view = await syncDaily();
    expect(ctx.chat[1].extra?.bbs_leaf?.text).toBe('前楼修复');
    expect(ctx.chat[3].extra?.bbs_leaf).toBe(later);
    const repaired = view.memories.find(m => m.content === '前楼修复')!;
    expect(repaired.inputRefs).toEqual(view.refs.slice(0, 2));
    expect((await statuses(lib, view)).get(repaired.id)).toBe('valid');
});


test('manual higher rebuild saves immediately when success preview is off', async () => {
  ctx.chat.push(message(true, '第二问'), message(false, '第二段正文'));
  ctx.chat[3].extra!.bbs_leaf = { id: 'second-leaf', text: '第二条摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
  memory.summaries.push({ id: 'high', text: '旧高层摘要', level: 1, createdAt: 1, auto: true, childIds: ['legacy-leaf', 'second-leaf'] });
  await syncDaily();
  api.apiSettings.summarySuccessPreviewEnabled = false;
  summaryResponseUi.selectedId = 0;
  vi.spyOn(api, 'engineActiveHere').mockReturnValue(true); vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
  vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true); vi.spyOn(client, 'requestViaMainApi').mockResolvedValue('{"summary":"直接重建"}');
  const previous = api.apiSettings.resummaryJailbreak;
  api.apiSettings.resummaryJailbreak = false;
  try {
    await regenerateHigherSummary('high');
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages.map(m => m.role)).toEqual(['system', 'system', 'user']);
    expect(messages.map(m => m.content).join('\n')).not.toMatch(/thinking|预填充|prefill|检查记录/i);
  } finally {
    api.apiSettings.resummaryJailbreak = previous;
  }
  expect(memory.summaries.find(s => s.id === 'high')!.text).toBe('直接重建');
  expect(summaryResponses[0].applied).toBe(true);
  expect(summaryResponseUi.selectedId).toBe(0);
});

function bindFinalityEvents() {
    dispose?.();
    const handlers = new Map<string, ((...args: any[]) => unknown)[]>();
    const keys = ['GENERATION_STARTED', 'GENERATION_STOPPED', 'GENERATION_ENDED', 'CHARACTER_MESSAGE_RENDERED', 'STREAM_TOKEN_RECEIVED',
        'MESSAGE_RECEIVED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_SWIPED', 'MESSAGE_DELETED', 'MESSAGE_SENT', 'CHAT_CHANGED'];
    ctx.eventTypes = Object.fromEntries(keys.map(key => [key, key])) as any;
    ctx.eventSource = { on: (key, fn) => handlers.set(key, [...(handlers.get(key) ?? []), fn]), off: () => {} };
    dispose = bindDaily();
    return async (key: string, ...args: any[]) => { for (const callback of handlers.get(key) ?? []) await callback(...args); };
}

test('live and stopped candidates never publish a partial current body or expose the old archive as host-current', async () => {
    const emit = bindFinalityEvents(), original = await syncDaily();
    await emit('GENERATION_STARTED', 'normal');
    expect((await syncDaily()).refs).toEqual(original.refs); // Generation interception can still archive stable prior context.
    ctx.chat.push(message(true, '新问题'), message(false, '尚未完成正文'));
    ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false, abortController: { signal: { aborted: false } } };
    await emit('CHARACTER_MESSAGE_RENDERED', 3);
    await expect(syncDaily()).rejects.toThrow('暂不归档');
    expect((await capture(lib, original.branch.id)).refs).toEqual(original.refs);
    expect(canonicalLeaves()).toEqual([]);
    await expect(readDailyReview()).rejects.toThrow('暂不归档');
    ctx.streamingProcessor.isFinished = true; ctx.streamingProcessor.abortController.signal.aborted = true;
    await emit('GENERATION_ENDED'); await emit('MESSAGE_RECEIVED', 3);
    await expect(syncDaily()).rejects.toThrow('暂不归档');
    const exported = JSON.stringify(await exportLibrary(lib));
    expect(exported).not.toContain('尚未完成正文');
    expect(dailyState.error).toContain('暂不归档');
});

test('only trusted explicit confirmation click plus matching edit events accepts stopped text; automatic and synthetic saves do not', async () => {
    let click: ((e: Event) => void) | undefined;
    const remove = vi.fn();
    vi.stubGlobal('document', { addEventListener: (event: string, callback: (e: Event) => void) => { if (event === 'click') click = callback; },
        removeEventListener: remove, querySelector: () => null, getElementById: () => null });
    const emit = bindFinalityEvents(); await syncDaily();
    await emit('GENERATION_STARTED', 'normal'); ctx.chat.push(message(false, '手停保留片段'));
    ctx.streamingProcessor = { messageId: 2, isFinished: true, abortController: { signal: { aborted: true } } };
    await emit('GENERATION_ENDED'); await emit('MESSAGE_RECEIVED', 2);
    const editor = { value: ctx.chat[2].mes };
    const element = { getAttribute: () => '2', querySelector: () => editor };
    const button = { closest: () => element };
    const event = (trusted: boolean) => ({ isTrusted: trusted, target: { closest: () => button } }) as unknown as Event;
    click!(event(false)); await emit('MESSAGE_EDITED', 2); await emit('MESSAGE_UPDATED', 2);
    await expect(syncDaily()).rejects.toThrow('暂不归档');
    click!(event(true)); // Trusted touch-generated click and mouse click share this native Event contract.
    await emit('MESSAGE_EDITED', 2); await emit('MESSAGE_UPDATED', 2);
    const saved = await syncDaily();
    expect(saved.sources.get(saved.refs[2].revision)?.content).toBe('手停保留片段');
    dispose?.(); expect(remove).toHaveBeenCalledWith('click', click, true);
});

test('a normal completed current generation archives, while an appended localized API marker quarantines the replacement', async () => {
    const emit = bindFinalityEvents(); await syncDaily();
    await emit('GENERATION_STARTED', 'normal'); ctx.chat.push(message(false, '完成后的新剧情'));
    ctx.streamingProcessor = { messageId: 2, isFinished: true, abortController: { signal: { aborted: false } } };
    await emit('GENERATION_ENDED'); await emit('MESSAGE_RECEIVED', 2);
    const completed = await syncDaily(); expect(completed.refs).toHaveLength(3);
    ctx.translate = () => 'API 错误';
    await emit('GENERATION_STARTED', 'regenerate'); ctx.chat[2].mes = '部分故事\n[API 错误]\n请求失败';
    ctx.streamingProcessor = { messageId: 2, isFinished: true, abortController: { signal: { aborted: false } } };
    await emit('GENERATION_ENDED'); await emit('MESSAGE_RECEIVED', 2);
    await expect(syncDaily()).rejects.toThrow('疑似 API 错误');
    expect((await capture(lib, completed.branch.id)).refs).toEqual(completed.refs);
    expect(canonicalLeaves()).toEqual([]);
});

test('completed reply receipt remains compatible with the verified visible-summary sidecar commit', async () => {
    const emit = bindFinalityEvents(); await syncDaily();
    await emit('GENERATION_STARTED', 'normal'); ctx.chat.push(message(false, '新剧情原文'));
    ctx.streamingProcessor = { messageId: 2, isFinished: true, abortController: { signal: { aborted: false } } };
    await emit('GENERATION_ENDED'); await emit('MESSAGE_RECEIVED', 2); await syncDaily();
    const committed = beginVisibleSummaryCommit(2);
    ctx.chat[2].extra!.bbs_leaf = { id: 'new-visible-summary', text: '经过验证的摘要', delta: {}, createdAt: 1, v: 1, swipe: 0 };
    ctx.chat[2].mes += '<bbs_items>已提交旁注</bbs_items>';
    committed();
    const saved = await syncDaily();
    expect(saved.sources.get(saved.refs[2].revision)?.content).toContain('已提交旁注');
    expect(dailyState.pending).toBe(false);
});

test('leaving and returning to the same chat array cannot revive an old generation with a late received event', async () => {
    const emit = bindFinalityEvents(), original = await syncDaily();
    let chatId = 'synthetic'; ctx.getCurrentChatId = () => chatId;
    await emit('GENERATION_STARTED', 'normal'); ctx.chat.push(message(false, '旧生成的未完成片段'));
    ctx.streamingProcessor = { messageId: 2, isFinished: false, abortController: { signal: { aborted: false } } };
    await emit('CHARACTER_MESSAGE_RENDERED', 2);
    const savedMessages = [...ctx.chat];
    chatId = 'other-chat'; ctx.chat.splice(0, ctx.chat.length, message(false, '另一个聊天'));
    await emit('CHAT_CHANGED');
    chatId = 'synthetic'; ctx.chat.splice(0, ctx.chat.length, ...savedMessages);
    await emit('CHAT_CHANGED');
    ctx.streamingProcessor.isFinished = true;
    await emit('MESSAGE_RECEIVED', 2); await emit('GENERATION_ENDED');
    await expect(syncDaily()).rejects.toThrow('暂不归档');
    expect(dailyState.status).toBe('回复未确认 · 暂不归档');
    expect((await capture(lib, original.branch.id)).refs).toEqual(original.refs);
});

test('library activation waits for the actual source writer and permits recovery after a settled failure', async () => {
    const order: string[] = [];
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    vi.mocked(ctx.saveChat).mockImplementationOnce(async () => {
        order.push('writer'); enter(); await held; order.push('failed'); throw new Error('合成保存失败');
    });
    const writing = syncDaily();
    const failed = expect(writing).rejects.toThrow('合成保存失败');
    await entered;
    const activation = serializeDailyActivation(async () => {
        expect(dailyState.pending).toBe(true); // A settled error is not an active writer.
        order.push('activation'); return 'new-library';
    });
    await Promise.resolve(); expect(order).toEqual(['writer']);
    release(); await failed;
    await expect(activation).resolves.toBe('new-library');
    expect(order).toEqual(['writer', 'failed', 'activation']);
    await expect(syncDaily()).resolves.toMatchObject({ refs: expect.any(Array) }); // Outside queue: no self-deadlock.
});

test('a surviving host binding with an empty active database can recover a valid package despite latched archive error', async () => {
    const original = await syncDaily(), pack = await exportLibrary(lib), originalBinding = structuredClone(ctx.chatMetadata.mnemosyne_binding_v1);
    const empty = await Library.open(freshLibraryName());
    lib.close(); lib = empty; await activateLibrary(empty); invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('绑定已改变');
    expect(dailyState.pending).toBe(true);
    expect(ctx.chatMetadata.mnemosyne_binding_v1).toEqual(originalBinding);
    await serializeDailyActivation(async () => {
        const restored = await restoreLibrary(pack);
        lib.close(); lib = restored;
    });
    invalidateDaily(); // Never sync recursively from the activation callback.
    const recovered = await syncDaily();
    expect(recovered.refs).toEqual(original.refs);
    expect(recovered.branch.id).toBe(original.branch.id);
    expect(dailyState.pending).toBe(false);
});


function enableDeletionDisk() {
    const files = new Map<string, Blob>();
    const disk = { list: vi.fn(async () => [...files.keys()]),
        read: vi.fn(async (key: string) => files.get(key)!),
        write: vi.fn(async (key: string, blob: Blob) => { files.set(key, blob); }),
        remove: vi.fn(async (key: string) => { files.delete(key); }),
        readSettings: vi.fn(async () => undefined), writeSettings: vi.fn(async () => {}) };
    const backups = new CoreBackups(disk);
    const connect = vi.spyOn(backupRuntime, 'getCoreBackups').mockResolvedValue(backups);
    const worker = vi.spyOn(backupWorker, 'runBackupWorker').mockRejectedValue(new Error('backup worker unavailable'));
    Object.assign(backupRuntime.coreBackupState, { enabled: true, available: true, settingsVerified: true });
    return { disk, backups, files, connect, worker };
}

test('deletion updates current body and summary without a protection file or warning', async () => {
    const old = await syncDaily();
    const { disk, files, connect, worker } = enableDeletionDisk();
    const warning = vi.fn(); Object.assign(window, { toastr: { warning } });
    ctx.chat.pop(); invalidateDaily();
    const current = await syncDaily();
    expect(current.refs).toHaveLength(1); expect(current.memories).toHaveLength(0);
    expect(await lib.get('source_bodies', old.refs[1].revision)).toBeUndefined();
    expect(files.size).toBe(0); expect(disk.write).not.toHaveBeenCalled(); expect(warning).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled(); expect(worker).not.toHaveBeenCalled();
});

test.each(['failed-disk', 'unverified-settings', 'unavailable'] as const)('shortened text and deletion do not depend on %s backups', async mode => {
    await syncDaily(); const { disk, connect, worker } = enableDeletionDisk();
    disk.write.mockRejectedValue(new Error('ENOSPC')); connect.mockRejectedValue(new Error('native API unavailable'));
    if (mode === 'unverified-settings') backupRuntime.coreBackupState.settingsVerified = false;
    if (mode === 'unavailable') Object.assign(backupRuntime.coreBackupState, { enabled: false, available: false });
    ctx.chat[1].mes = '短'; invalidateDaily();
    const edited = await syncDaily(); expect(edited.sources.get(edited.refs[1].revision)?.content).toBe('短');
    ctx.chat.pop(); invalidateDaily(); expect((await syncDaily()).refs).toHaveLength(1);
    expect(dailyState.pending).toBe(false); expect(connect).not.toHaveBeenCalled(); expect(worker).not.toHaveBeenCalled();
    expect(disk.write).not.toHaveBeenCalled();
});

test('host changes during source preflight cannot apply stale deletion', async () => {
    const old = await syncDaily(); enableDeletionDisk();
    const original = sourceSyncGuard.sourceSyncBaseline;
    vi.spyOn(sourceSyncGuard, 'sourceSyncBaseline').mockImplementationOnce(async (...args) => {
        const result = await original(...args); ctx.chat.push(message(false, '新的回复')); return result;
    });
    ctx.chat.pop(); invalidateDaily();
    await expect(syncDaily()).rejects.toThrow('归档校验期间改变');
    expect((await lib.get<any>('branches', old.branch.id)).head).toBe(old.branch.head);
    expect(await lib.get('source_bodies', old.refs[1].revision)).toBeDefined();
});

test('empty observation and regenerated identities cannot erase the current archive', async () => {
    const old = await syncDaily(); const { disk } = enableDeletionDisk();
    ctx.chat = []; invalidateDaily(); await expect(syncDaily()).rejects.toThrow('无法确认正常删除');
    ctx.chat = [message(true, '替代消息')]; invalidateDaily(); await expect(syncDaily()).rejects.toThrow('无法确认正常删除');
    expect((await lib.get<any>('branches', old.branch.id)).head).toBe(old.branch.head);
    expect(disk.write).not.toHaveBeenCalled();
});

test('separate deletion bursts and shortened edits never export extra backups', async () => {
    for (let i = 0; i < 4; i++) ctx.chat.push(message(true, `可删除 ${i}`));
    await syncDaily(); const { disk, connect, worker } = enableDeletionDisk();
    for (let i = 0; i < 4; i++) {
        ctx.chat.pop(); invalidateDaily();
        await Promise.all(Array.from({ length: 20 }, () => syncDaily()));
    }
    ctx.chat[1].mes = '短'; invalidateDaily(); await syncDaily();
    expect(disk.write).not.toHaveBeenCalled(); expect(connect).not.toHaveBeenCalled(); expect(worker).not.toHaveBeenCalled();
    expect(dailyState.pending).toBe(false);
});

test('pending backup writer reservation does not delay normal source deletion', async () => {
    await syncDaily(); const { backups, disk } = enableDeletionDisk();
    let release!: () => void;
    const pending = backups.runExclusive(() => new Promise<void>(resolve => { release = resolve; }));
    await Promise.resolve();
    try {
        ctx.chat.pop(); invalidateDaily(); expect((await syncDaily()).refs).toHaveLength(1);
        expect(disk.write).not.toHaveBeenCalled();
    } finally { release(); await pending; }
});

test('explicit archive deletion ignores backup failure and creates no before/after package', async () => {
    const current = await syncDaily();
    const disposable = await canonical.synchronize(lib, observation(1, 'disposable-test-archive'));
    const plan = await previewArchiveDeletion(lib, disposable.id);
    const { disk, files, connect, worker } = enableDeletionDisk();
    disk.write.mockRejectedValue(new Error('ENOSPC')); backupRuntime.coreBackupState.settingsVerified = false;
    await deleteDailyArchive(lib, plan, () => true);
    expect(await lib.get('branches', disposable.id)).toBeUndefined();
    expect(await lib.get('branches', current.branch.id)).toBeDefined(); expect(dailyState.pending).toBe(false);
    expect(files.size).toBe(0); expect(disk.write).not.toHaveBeenCalled(); expect(disk.remove).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled(); expect(worker).not.toHaveBeenCalled();
});

test('explicit archive deletion still rejects a stale preview before mutation', async () => {
    await syncDaily(); const disposable = await canonical.synchronize(lib, observation(1, 'disposable-test-archive'));
    const plan = await previewArchiveDeletion(lib, disposable.id); const { disk } = enableDeletionDisk();
    await expect(deleteDailyArchive(lib, plan, () => false)).rejects.toThrow('重新预览');
    expect(await lib.get('branches', disposable.id)).toBeDefined(); expect(disk.write).not.toHaveBeenCalled();
});


async function nativeEditFixture() {
    let captureClick: ((e: Event) => void) | undefined, captureInput: ((e: Event) => void) | undefined;
    vi.stubGlobal('document', { addEventListener: (event: string, fn: (e: Event) => void) => { if (event === 'click') captureClick = fn; if (event === 'input') captureInput = fn; },
        removeEventListener: vi.fn(), querySelector: () => null, getElementById: () => null });
    const emit = bindFinalityEvents(), original = await syncDaily();
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    api.apiSettings.summaryEditPromptEnabled = true;
    const stopPrompt = bindSummaryEditPrompt()!;
    const click = (floor: number, text: string, trusted = true) => {
        const element = { getAttribute: () => String(floor), querySelector: () => ({ value: text }) };
        const button = { closest: () => element };
        captureClick!({ isTrusted: trusted, target: { closest: () => button } } as unknown as Event);
    };
    const close = () => { stopPrompt(); api.apiSettings.summaryEditPromptEnabled = false; deferSummaryEdit(); };
    const type = (floor: number, text: string) => captureInput!({ isTrusted: true, target: {
        value: text, matches: () => true, closest: () => ({ getAttribute: () => String(floor) }),
    } } as unknown as Event);
    const tap = () => captureClick!({ isTrusted: true, target: { closest: () => null } } as unknown as Event);
    return { emit, original, click, type, tap, close, captureClick };
}

test.each(['migrated', 'generated'] as const)('native edit keeps the edited floor and its link through approval and manual revision (%s)', async kind => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        const { reorganizeCoreLibrary } = await import('./core-reorganization');
        const next = await Library.open((await reorganizeCoreLibrary(lib, async () => true)).library, true);
        const old = lib; await activateLibrary(next); lib = next; old.close();
        const floor = kind === 'generated' ? 3 : 1;
        if (kind === 'generated') {
            ctx.chat.push(message(true, '迁移后的新问题'), message(false, '迁移后的新回复'));
            const evidence = await captureSummaryEvidence([floor - 1, floor]);
            ctx.chat[floor].extra!.bbs_leaf = { id: 'new-leaf', text: '新摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
            attachSummaryEvidence(ctx.chat, floor, evidence, [floor - 1, floor]);
        }
        ctx.chat.push(message(true, '下一个问题'), message(false, '下一楼回复'));
        ctx.chat[floor + 2].extra!.bbs_leaf = { id: 'later-floor', text: '下一楼的摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
        const current = await syncDaily(), leaf = current.memories.find(m => m.anchor === current.refs[floor].message)!;
        const { saveMemberships } = await import('./event-memberships');
        const event = await saveMemberships(lib, current, { mode: 'add', memories: [leaf.id], eventIds: [], newTitle: '原事件' });
        const body = '人工修正本层正文';
        click(floor, body); ctx.chat[floor].mes = body;
        await emit('MESSAGE_EDITED', floor); await emit('MESSAGE_UPDATED', floor);
        await prepareSummaryEditPrompt(floor);
        expect(summaryEditPrompt.count).toBe(1);
        const review = (await readDailyReview())!;
        const pending = review.view.memories.find(m => m.owner === leaf.owner)!;
        expect(pending.content).toBe(leaf.content);
        expect(review.validity.get(pending.id)).toBe('needs_review');
        const later = review.view.memories.find(m => m.hostId === 'later-floor')!;
        expect(review.validity.get(later.id)).toBe('valid');
        await resolveSummaryEdit('keep');
        expect(summaryEditPrompt.error).toBe('');
        let after = await syncDaily();
        const kept = after.memories.find(m => m.owner === pending.owner)!;
        expect((await statuses(lib, after)).get(kept.id)).toBe('valid');
        expect((await eventView(lib, after)).cards[0].members.map(m => m.memory)).toEqual([kept.id]);
        const { editLeafAt } = await import('@/memory/apply');
        expect(editLeafAt(floor, '人工修改当层摘要', '', '')).toBe(true);
        after = await syncDaily();
        const saved = after.memories.find(m => m.owner === leaf.owner)!;
        expect(saved.content).toBe('人工修改当层摘要');
        expect(saved.id).not.toBe(leaf.id);
        expect((await statuses(lib, after)).get(saved.id)).toBe('valid');
        expect((await eventView(lib, after)).cards[0].members.map(m => m.memory)).toEqual([saved.id]);
        expect(bridge.currentMembershipHints()?.get(saved.hostId)?.map(h => h.id)).toEqual([event.created]);
        await exportLibrary(lib);
    } finally { close(); }
});

test('keyboard edit of a verified reply retains the summary and overview without a save-button click', async () => {
    const { emit, type, close, original } = await nativeEditFixture();
    try {
        const leaf = original.memories[0], text = '已修订的章节';
        await editEvent(lib, original, null, { title: '键盘修订', status: 'open', keywords: [], overview: '一直保留',
            summarized: [leaf.id] }, { memory: leaf.id, active: true, kind: 'reference' });
        type(1, text); ctx.chat[1].mes = text;
        await emit('MESSAGE_EDITED', 1); await emit('MESSAGE_UPDATED', 1); await prepareSummaryEditPrompt(1);
        expect(summaryEditPrompt.draft?.hostId).toBe(leaf.hostId);
        await resolveSummaryEdit('keep'); expect(summaryEditPrompt.error).toBe('');
        const view = await syncDaily();
        expect(view.memories[0]).toMatchObject({ owner: leaf.owner, content: leaf.content });
        expect((await statuses(lib, view)).get(view.memories[0].id)).toBe('valid');
        expect(bridge.unarchivedSummaries.value.size).toBe(0);
        expect((await eventView(lib, view)).cards[0]).toMatchObject({ needsReview: false, meta: { overview: '一直保留' } });
    } finally { close(); }
});

test.each(['retired', 'already-pending'] as const)('L0 edit reviews old %s L1/L2 one at a time without confirming unrelated history', async mode => {
    const { editLeafAt } = await import('@/memory/apply');
    const { close } = await nativeEditFixture();
    try {
        ctx.chat.push(message(true, '其他输入'), message(false, '其他回复'));
        ctx.chat[3].extra!.bbs_leaf = { id: 'other-leaf', text: '另一条摘要', delta: {}, createdAt: 2, v: 1, swipe: 0 };
        memory.summaries.push(
            { id: 'linked-1', text: '保留的 L1', level: 1, createdAt: 3, auto: true, childIds: ['legacy-leaf'] },
            { id: 'linked-2', text: '保留的 L2', level: 2, createdAt: 4, auto: true, childIds: ['linked-1'] },
            { id: 'other', text: '不相关的 L1', level: 1, createdAt: 5, auto: true, childIds: ['other-leaf'] });
        await syncDaily();
        expect(editLeafAt(3, '其他楼的旧修订', '', '')).toBe(true);
        await syncDaily();
        if (mode === 'retired') ctx.chat[1].extra!.bbs_leaf!.text = '老版本的小修';
        else expect(editLeafAt(1, '之前的小修', '', '')).toBe(true);
        const old = mode === 'retired' ? await legacyRetiredHigherFixture(['linked-1', 'linked-2']) : await syncDaily();
        expect(old.memories.some(m => m.hostId === 'linked-1')).toBe(mode === 'already-pending');
        expect(editLeafAt(1, '全书二十一章', '', '')).toBe(true);
        await vi.waitFor(() => expect(summaryEditPrompt.open).toBe(true));
        expect(summaryEditPrompt.draft).toMatchObject({ hostId: 'linked-1', level: 1 });
        expect(summaryEditPrompt.count).toBe(2);
        const writes = vi.spyOn(canonical, 'keepSummaries'), send = vi.spyOn(client, 'requestViaMainApi');
        await resolveSummaryEdit('keep');
        expect(summaryEditPrompt.error).toBe(''); expect(summaryEditPrompt.open).toBe(true);
        expect(summaryEditPrompt.draft).toMatchObject({ hostId: 'linked-2', level: 2 });
        const between = await syncDaily(), betweenStates = await statuses(lib, between);
        expect(betweenStates.get(between.memories.find(m => m.hostId === 'linked-1')!.id)).toBe('valid');
        const pendingHigher = between.memories.find(m => m.hostId === 'linked-2');
        if (pendingHigher) expect(betweenStates.get(pendingHigher.id)).toBe('needs_rebuild');
        expect(writes).toHaveBeenCalledTimes(1);
        await resolveSummaryEdit('keep');
        expect(summaryEditPrompt.error).toBe(''); expect(summaryEditPrompt.open).toBe(false);
        expect(writes).toHaveBeenCalledTimes(2); expect(send).not.toHaveBeenCalled();
        dispose?.(); dispose = bindDaily();
        const view = await syncDaily(), states = await statuses(lib, view);
        const byHost = new Map(view.memories.map(m => [m.hostId, m]));
        for (const id of ['legacy-leaf', 'linked-1', 'linked-2']) expect(states.get(byHost.get(id)!.id)).toBe('valid');
        expect(byHost.get('linked-1')?.content).toBe('保留的 L1');
        expect(byHost.get('linked-2')?.content).toBe('保留的 L2');
        expect(states.get(byHost.get('other')!.id)).toBe('needs_rebuild');
        const evidence = await captureSummaryEvidence([], ['linked-1', 'linked-2']);
        expect(evidence!.allowedDependencies).toEqual(['linked-1', 'linked-2']);
        await exportLibrary(lib);
    } finally { close(); }
});

test('native edit saves text, people and membership before separately reviewing its higher summary', async () => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        memory.summaries.push({ id: 'book-high', text: '讨论书的章节', level: 1, createdAt: 2, auto: true, childIds: ['legacy-leaf'] });
        let view = await syncDaily();
        const source = view.memories[0];
        const first = await editEvent(lib, view, null, { title: '书的来历', status: 'open', keywords: ['书'],
            overview: '书已交到读者手里', summarized: [source.id] }, { memory: source.id, active: true, kind: 'reference' });
        view = await syncDaily();
        const card = (await eventView(lib, view)).cards[0];
        await editEvent(lib, view, first, { ...card.meta, latestProgress: { version: 1, text: '读者已签收', memory: source.id, time: '' } });
        const second = await editEvent(lib, await syncDaily(), null, { title: '校订章节', status: 'open', keywords: [] });
        await syncDaily();
        click(1, '这本书共二十一章'); ctx.chat[1].mes = '这本书共二十一章';
        await emit('MESSAGE_EDITED', 1); await emit('MESSAGE_UPDATED', 1);
        await prepareSummaryEditPrompt(1);
        const draft = summaryEditPrompt.draft!;
        expect(draft.eventIds).toEqual([first]); draft.text = '全书二十一章'; draft.participants = '甲、乙'; draft.eventIds.push(second);
        const sync = vi.spyOn(canonical, 'synchronize');
        await resolveSummaryEdit('keep');
        expect(summaryEditPrompt.error).toBe(''); expect(summaryEditPrompt.open).toBe(true);
        expect(summaryEditPrompt.draft).toMatchObject({ hostId: 'book-high', level: 1 });
        expect(sync).toHaveBeenCalledTimes(1);
        const between = await syncDaily(), betweenStates = await statuses(lib, between);
        expect(betweenStates.get(between.memories.find(m => m.hostId === 'book-high')!.id)).toBe('needs_rebuild');
        await resolveSummaryEdit('keep');
        expect(summaryEditPrompt.error).toBe(''); expect(summaryEditPrompt.open).toBe(false);
        dispose?.(); dispose = bindDaily(); view = await syncDaily();
        expect(dailyState.review).toBe(0); expect(bridge.unarchivedSummaries.value.size).toBe(0);
        const leaf = view.memories.find(m => m.owner === source.owner)!;
        expect(leaf).toMatchObject({ content: '全书二十一章', tags: { participants: ['甲','乙'] } });
        const cards = (await eventView(lib, view)).cards;
        expect(cards.find(c => c.chain.id === first)).toMatchObject({ blocked: false, needsReview: false, meta: {
            overview: '书已交到读者手里', summarized: [leaf.id], latestProgress: { memory: leaf.id, text: '读者已签收' } } });
        expect(cards.find(c => c.chain.id === second)?.members.map(m => m.memory)).toEqual([leaf.id]);
        await exportLibrary(lib);
    } finally { close(); }
});

test.each(['keep', 'update'] as const)('native error-suffix deletion waits for UPDATED then retires old summary; %s cannot revive it', async action => {
    const { emit, original, click, close } = await nativeEditFixture();
    try {
        const fullBody = '已经完整输出并由用户核对的正文';
        ctx.translate = () => 'API错误';
        await emit('GENERATION_STARTED', 'regenerate');
        ctx.chat[1].mes = `${fullBody}\n[API错误]\nstream failed after content`;
        ctx.streamingProcessor = { messageId: 1, isFinished: true, isStopped: false,
            abortController: { signal: { aborted: false } } };
        await emit('MESSAGE_RECEIVED', 1);
        const key = 'mnemosyne_reply_finality_v1';
        expect((ctx.chat[1].extra![key] as any).state).toBe('uncertain');
        await expect(syncDaily()).rejects.toThrow('暂不归档');
        ctx.streamingProcessor = null;
        // Replace a stale gray dialog from a previous attempt, then let host
        // content preparation take longer than the old fixed 350ms delay.
        Object.assign(summaryEditPrompt, { open: true, count: 0, error: '旧的未确认状态' });
        click(1, fullBody); ctx.chat[1].mes = fullBody;
        await emit('MESSAGE_EDITED', 1);
        await new Promise(resolve => setTimeout(resolve, 400));
        expect(summaryEditPrompt.open).toBe(false);
        expect((ctx.chat[1].extra![key] as any).state).toBe('uncertain');
        await emit('MESSAGE_UPDATED', 1);
        await new Promise(resolve => setTimeout(resolve, 250));
        expect((ctx.chat[1].extra![key] as any).state).toBe('edited');
        expect(summaryEditPrompt.open).toBe(false);
        expect(await lib.all('reviews')).toEqual([]);
        expect((await readDailyReview())!.view.memories).toEqual([]);
        expect(await lib.get('memory_revisions', original.memories[0].id)).toBeUndefined();
        const engine = await import('@/memory/engine');
        const regenerate = vi.spyOn(engine, 'regenerateFloor');
        await resolveSummaryEdit(action);
        expect(regenerate).not.toHaveBeenCalled();
        expect((await syncDaily()).memories).toEqual([]);
    } finally { close(); }
});

test.each(['defer', 'disabled', 'chat', 'swipe', 'generation'])('late UPDATED does not reopen after %s invalidates the pending prompt', async changed => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        click(0, '修改后的用户消息'); ctx.chat[0].mes = '修改后的用户消息'; await emit('MESSAGE_EDITED', 0);
        if (changed === 'defer') deferSummaryEdit();
        if (changed === 'disabled') api.apiSettings.summaryEditPromptEnabled = false;
        if (changed === 'chat') { ctx.getCurrentChatId = () => 'another-chat'; await emit('CHAT_CHANGED'); }
        if (changed === 'swipe') ctx.chat[0].swipe_id = 1;
        if (changed === 'generation') await emit('GENERATION_STARTED', 'normal');
        await emit('MESSAGE_UPDATED', 0);
        await new Promise(resolve => setTimeout(resolve, 250));
        expect(summaryEditPrompt.open).toBe(false);
    } finally { close(); }
});

test('ordinary user edits offer the paired summary for review once; duplicate UPDATED leaves a deferred prompt closed', async () => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        click(0, '用户明确修订的问题'); ctx.chat[0].mes = '用户明确修订的问题';
        await emit('MESSAGE_EDITED', 0); await emit('MESSAGE_UPDATED', 0);
        await vi.waitFor(() => expect(summaryEditPrompt).toMatchObject({ open: true, count: 1 }));
        expect((await syncDaily()).memories).toHaveLength(1);
        deferSummaryEdit(); await emit('MESSAGE_UPDATED', 0);
        await new Promise(resolve => setTimeout(resolve, 250));
        expect(summaryEditPrompt.open).toBe(false);
    } finally { close(); }
});


test.each(['generation', 'swipe', 'deletion'])('settled edit prompt is cancelled before its timer by %s', async changed => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        click(0, '保存后的问题'); ctx.chat[0].mes = '保存后的问题';
        await emit('MESSAGE_EDITED', 0); await emit('MESSAGE_UPDATED', 0);
        if (changed === 'generation') await emit('GENERATION_STARTED', 'normal');
        if (changed === 'swipe') { ctx.chat[0].swipe_id = 1; await emit('MESSAGE_SWIPED', 0); }
        if (changed === 'deletion') { ctx.chat.pop(); await emit('MESSAGE_DELETED', 1); }
        await new Promise(resolve => setTimeout(resolve, 250));
        expect(summaryEditPrompt.open).toBe(false);
    } finally { close(); }
});

test.each(['generation', 'swipe', 'defer'])('in-flight prompt preparation cannot reopen after %s', async changed => {
    const { emit, click, close } = await nativeEditFixture();
    let release!: () => void, entered!: () => void;
    const paused = new Promise<void>(resolve => { release = resolve; });
    const checking = new Promise<void>(resolve => { entered = resolve; });
    const original = bridge.dailyCurrent;
    vi.spyOn(bridge, 'dailyCurrent').mockImplementationOnce(async (...args) => {
        const current = await original(...args); entered(); await paused; return current;
    });
    try {
        click(0, '保存后的问题'); ctx.chat[0].mes = '保存后的问题';
        await emit('MESSAGE_EDITED', 0); await emit('MESSAGE_UPDATED', 0);
        await checking;
        if (changed === 'generation') await emit('GENERATION_STARTED', 'normal');
        if (changed === 'swipe') { ctx.chat[0].swipe_id = 1; await emit('MESSAGE_SWIPED', 0); }
        if (changed === 'defer') deferSummaryEdit();
        release(); await new Promise(resolve => setTimeout(resolve, 50));
        expect(summaryEditPrompt.open).toBe(false);
    } finally { release(); close(); }
});

// Diagnosis only: an ignored earlier error, not the newest edited floor, owns the quarantine.
test('historical API-error blocks archiving but editing a summary-free reply stays silent until the old floor is confirmed', async () => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        const key = 'mnemosyne_reply_finality_v1', fullBody = '旧楼已完整输出的正文';
        ctx.translate = () => 'API错误';
        await emit('GENERATION_STARTED', 'regenerate');
        ctx.chat[1].mes = `${fullBody}\n[API错误]\n尾部错误`;
        ctx.streamingProcessor = { messageId: 1, isFinished: true, isStopped: false,
            abortController: { signal: { aborted: false } } };
        await emit('MESSAGE_RECEIVED', 1); ctx.streamingProcessor = null;
        // The user continues chatting without handling the old gray prompt.
        ctx.chat.push(message(true, '后来新的问题'));
        await emit('GENERATION_STARTED', 'normal');
        ctx.chat.push(message(false, '最新正常答复'));
        ctx.streamingProcessor = { messageId: 3, isFinished: true, isStopped: false,
            abortController: { signal: { aborted: false } } };
        await emit('MESSAGE_RECEIVED', 3); await emit('GENERATION_ENDED'); ctx.streamingProcessor = null;
        click(3, '最新编辑后的答复'); ctx.chat[3].mes = '最新编辑后的答复';
        await emit('MESSAGE_EDITED', 3); await emit('MESSAGE_UPDATED', 3);
        await new Promise(resolve => setTimeout(resolve, 250));
        expect((ctx.chat[3].extra![key] as any).state).toBe('edited');
        expect((ctx.chat[1].extra![key] as any).state).toBe('uncertain');
        expect(summaryEditPrompt).toMatchObject({ open: false, count: 0, draft: null });
        expect(dailyState.error).toContain('暂不归档');
        expect(bridge.dailyReplyBlocker.value).toMatchObject({ floor: 1, reason: 'api_error' });
        const before = JSON.stringify(ctx.chat), saves = vi.mocked(ctx.saveChat).mock.calls.length;
        const page = await bridge.readReplyBlockers();
        expect(page.items.map(item => item.floor)).toEqual([1]);
        expect(JSON.stringify(ctx.chat)).toBe(before); expect(ctx.saveChat).toHaveBeenCalledTimes(saves);
        expect(dailyState.pending).toBe(true);
        expect(await lib.all('reviews')).toEqual([]);
        // The same native confirmation path supports a historical, non-tail floor.
        click(1, fullBody); ctx.chat[1].mes = fullBody;
        await emit('MESSAGE_EDITED', 1); await emit('MESSAGE_UPDATED', 1);
        await new Promise(resolve => setTimeout(resolve, 250));
        expect((ctx.chat[1].extra![key] as any).state).toBe('edited');
        expect(summaryEditPrompt.open).toBe(false);
        expect((await syncDaily()).memories).toEqual([]);
        expect(dailyState.pending).toBe(false);
        expect(await lib.all('reviews')).toEqual([]); // Explicit body acceptance is not summary acceptance.
    } finally { close(); }
});


test('ordinary stream-token fast path neither advances diagnostic epoch nor scans history', async () => {
    const emit = bindFinalityEvents();
    await emit('GENERATION_STARTED', 'normal'); ctx.chat.push(message(false, '片段'));
    ctx.streamingProcessor = { messageId: 2, isFinished: false, isStopped: false };
    await emit('STREAM_TOKEN_RECEIVED');
    const epoch = bridge.replyDiagnosticEpoch.value;
    const inspect = vi.spyOn(bridge, 'readReplyBlockers');
    for (let i = 0; i < 100; i++) { ctx.chat[2].mes += '字'; await emit('STREAM_TOKEN_RECEIVED'); }
    expect(bridge.replyDiagnosticEpoch.value).toBe(epoch); expect(inspect).not.toHaveBeenCalled();
});

test('a host edit event invalidates diagnostic continuation without automatically rescanning', async () => {
    const emit = bindFinalityEvents();
    ctx.chat.push(...Array.from({ length: 210 }, () => message(true, '后续用户消息')));
    const page = await bridge.readReplyBlockers(); expect(page.next).toBeDefined();
    await emit('MESSAGE_EDITED', 0);
    await expect(bridge.readReplyBlockers(page.next)).rejects.toThrow('重新检查');
});

test.each([false, true])('old-floor summary saves during new streaming reply; archive and tables catch up once (tables=%s)', async tables => {
    const { runSummary, engineState } = await import('@/memory/engine');
    const { flushLeavesNow } = await import('@/memory/store');
    const { newTable, saveTable } = await import('./tables');
    const { refreshDailyTables } = await import('./bridge');
    delete ctx.chat[1].extra!.bbs_leaf;
    const emit = bindFinalityEvents(), original = await syncDaily();
    let tableId = '';
    if (tables) {
        const def = newTable(original, '并行摘要表');
        def.columns = [{ id: 'key', name: '条目', type: 'text', mode: 'lock', description: '' }, { id: 'v', name: '事项', type: 'text', mode: 'append', description: '' }];
        await saveTable(lib, original, def); await refreshDailyTables(); tableId = def.id;
    }
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true); vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    const request = vi.spyOn(client, 'requestViaMainApi').mockImplementation(async () => {
        await emit('GENERATION_STARTED', 'normal');
        ctx.chat.push(message(true, '后续输入'), message(false, '正在生成'));
        ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false, abortController: { signal: { aborted: false } } };
        await emit('CHARACTER_MESSAGE_RENDERED', 3);
        await expect(syncDaily()).rejects.toThrow('暂不归档');
        return JSON.stringify({ summary: '独立的旧楼摘要', ...(tables ? { customTables: [{ table_id: tableId, add: [{ key: '已发生事项', v: '已发生的事项' }], update: [] }] } : {}) });
    });
    try {
        await runSummary(1, { checkResummary: false });
        expect(engineState.lastError).toBe('');
        expect(ctx.chat[1].extra!.bbs_leaf!.text).toBe('独立的旧楼摘要');
        expect(request).toHaveBeenCalledTimes(1);
        flushLeavesNow();
        expect(ctx.saveChat).toHaveBeenCalled();
        expect((await capture(lib, original.branch.id)).refs).toEqual(original.refs);
        expect(await lib.all('table_receipts')).toHaveLength(0);
        ctx.chat[3].mes = '完成的新正文';
        ctx.streamingProcessor!.isFinished = true;
        await emit('MESSAGE_RECEIVED', 3); await emit('GENERATION_ENDED');
        ctx.streamingProcessor = null;
        const saved = await syncDaily();
        expect(saved.refs).toHaveLength(4);
        const summary = saved.memories.find(m => m.content === '独立的旧楼摘要')!;
        expect(summary).toBeDefined();
        expect((await statuses(lib, saved)).get(summary.id)).toBe('valid');
        expect(summary.inputRefs).toEqual(original.refs);
        await syncDaily();
        expect(await lib.all('table_receipts')).toHaveLength(tables ? 1 : 0);
        expect(await lib.all('custom_table_rows')).toHaveLength(tables ? 1 : 0);
    } finally { flushLeavesNow(); }
});

test('summary prefix evidence tolerates suffix streaming across async validation but rejects source and lifecycle changes', async () => {
    const emit = bindFinalityEvents(); await syncDaily();
    await emit('GENERATION_STARTED', 'normal');
    ctx.chat.push(message(true, '新输入'), message(false, '流式正文'));
    ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false };
    await emit('CHARACTER_MESSAGE_RENDERED', 3);
    const evidence = await captureSummaryEvidence([0, 1]);
    ctx.chat[3].mes += '继续增长'; await emit('CHARACTER_MESSAGE_RENDERED', 3);
    expect(() => assertSummaryEvidence(evidence)).not.toThrow();
    ctx.chat[1].mes += '编辑旧楼';
    expect(() => assertSummaryEvidence(evidence)).toThrow('已改变');
});

test.each(['edit', 'swipe', 'delete', 'chat', 'table', 'later-summary', 'policy'] as const)('parallel summary still rejects conflicting %s changes', async change => {
    const { runSummary, engineState } = await import('@/memory/engine');
    const { flushLeavesNow } = await import('@/memory/store');
    const { newTable, saveTable } = await import('./tables');
    const { refreshDailyTables } = await import('./bridge');
    delete ctx.chat[1].extra!.bbs_leaf;
    const emit = bindFinalityEvents(), view = await syncDaily();
    const def = newTable(view, '版本校验表');
    def.columns = [{ id: 'key', name: '条目', type: 'text', mode: 'lock', description: '' }, { id: 'v', name: '事项', type: 'text', mode: 'append', description: '' }];
    await saveTable(lib, view, def); await refreshDailyTables();
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true); vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    vi.spyOn(client, 'requestViaMainApi').mockImplementation(async () => {
        await emit('GENERATION_STARTED', 'normal');
        ctx.chat.push(message(true, '新输入'), message(false, '新正文片段'));
        ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false };
        await emit('CHARACTER_MESSAGE_RENDERED', 3);
        if (change === 'edit') ctx.chat[1].mes += '修改';
        if (change === 'swipe') ctx.chat[1].swipe_id = 1;
        if (change === 'delete') ctx.chat.splice(1, 1);
        if (change === 'chat') { ctx.getCurrentChatId = () => 'other'; await emit('CHAT_CHANGED'); }
        if (change === 'table') { const saved = (await lib.get<typeof def>('custom_table_defs', def.id))!; await saveTable(lib, await capture(lib, view.branch.id), { ...saved, name: saved.name + '修改' }); }
        if (change === 'later-summary') ctx.chat[3].extra!.bbs_leaf = { id: 'later', text: '后楼已摘', delta: {}, createdAt: 2, v: 1, swipe: 0 };
        if (change === 'policy') invalidateDaily('权限已改变');
        return JSON.stringify({ summary: '不能写入', customTables: [{ table_id: def.id, add: [{ key: '旧请求行', v: '旧返回' }], update: [] }] });
    });
    try {
        await runSummary(1, { checkResummary: false });
        expect(engineState.lastError).not.toBe('');
        expect(ctx.chat.some(m => m.extra?.bbs_leaf?.text === '不能写入')).toBe(false);
        expect(await lib.all('table_receipts')).toHaveLength(0);
    } finally { flushLeavesNow(); }
});

test('stream render bursts do not repeatedly scan old bodies, refresh prompts or retry full archiving', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
        const emit = bindFinalityEvents(); await syncDaily();
        await emit('GENERATION_STARTED', 'normal');
        ctx.chat.push(message(true, '新输入'), message(false, '流式正文'));
        ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false };
        await emit('CHARACTER_MESSAGE_RENDERED', 3);
        await vi.advanceTimersByTimeAsync(500);
        const body = ctx.chat[0].mes; let reads = 0;
        Object.defineProperty(ctx.chat[0], 'mes', { configurable: true, get: () => { reads++; return body; } });
        const get = vi.spyOn(lib, 'get'), prompt = vi.mocked(ctx.setExtensionPrompt!); prompt.mockClear();
        for (let i = 0; i < 100; i++) {
            ctx.chat[3].mes += '字';
            await emit('CHARACTER_MESSAGE_RENDERED', 3);
            await emit('STREAM_TOKEN_RECEIVED');
            await vi.advanceTimersByTimeAsync(40);
        }
        expect(reads).toBe(0);
        expect(get).not.toHaveBeenCalled();
        expect(prompt).not.toHaveBeenCalled();
        Object.defineProperty(ctx.chat[0], 'mes', { configurable: true, writable: true, value: body });
        ctx.streamingProcessor!.isFinished = true;
        await emit('MESSAGE_RECEIVED', 3); await emit('GENERATION_ENDED'); ctx.streamingProcessor = null;
        expect((await syncDaily()).refs).toHaveLength(4);
    } finally { vi.useRealTimers(); }
});

test('summary prefix checks never read the unrelated streaming body or rescan all floors for each receipt', async () => {
    const emit = bindFinalityEvents(); await syncDaily();
    await emit('GENERATION_STARTED', 'normal');
    ctx.chat.push(message(true, '新输入'), message(false, '流式正文'));
    ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false };
    await emit('CHARACTER_MESSAGE_RENDERED', 3);
    const text = ctx.chat[3].mes; let reads = 0;
    Object.defineProperty(ctx.chat[3], 'mes', { configurable: true, get: () => { reads++; return text; } });
    const evidence = await captureSummaryEvidence([0, 1]);
    expect(evidence?.current).toBeTypeOf('function');
    expect(() => assertSummaryEvidence(evidence)).not.toThrow();
    expect(reads).toBe(0);
    Object.defineProperty(ctx.chat[3], 'mes', { configurable: true, writable: true, value: text });
});

test('historical dependency with verified generated sidecar does not send old-floor summary through live suffix archive gate', async () => {
    const emit = bindFinalityEvents();
    await syncDaily();
    const evidence = await captureSummaryEvidence([0, 1]);
    ctx.chat[1].mes += '\n<bbs_items>程序写入的合成旁注</bbs_items>';
    attachSummaryEvidence(ctx.chat, 1, evidence, [0, 1]);
    ctx.chat.push(message(true, '下一轮问题'), message(false, '下一轮完整回复'));
    const prior = await syncDaily();
    expect((await statuses(lib, prior)).get(prior.memories[0].id)).toBe('valid');
    const start = await captureSummaryEvidence([2, 3], ['legacy-leaf']);
    await emit('GENERATION_STARTED', 'normal');
    ctx.chat.push(message(true, '最新问题'), message(false, '尚在生成'));
    ctx.streamingProcessor = { messageId: 5, isFinished: false, isStopped: false };
    await emit('CHARACTER_MESSAGE_RENDERED', 5);
    const returned = await captureSummaryEvidence([2, 3], ['legacy-leaf']);
    expect(returned!.inputRefs).toEqual(start!.inputRefs);
    expect(returned!.allowedDependencies).toContain('legacy-leaf');
    expect(() => assertSummaryEvidence(returned)).not.toThrow();
});

test('summary with historical sidecar dependency actually writes its leaf before streaming suffix ends', async () => {
    const { runSummary, engineState } = await import('@/memory/engine');
    const { flushLeavesNow } = await import('@/memory/store');
    const emit = bindFinalityEvents(); await syncDaily();
    const first = await captureSummaryEvidence([0, 1]);
    ctx.chat[1].mes += '\n<bbs_items>已验证历史旁注</bbs_items>';
    attachSummaryEvidence(ctx.chat, 1, first, [0, 1]);
    ctx.chat.push(message(true, '第二轮输入'), message(false, '需要第一次补摘的第二轮回复'));
    const prior = await syncDaily();
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true); vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    vi.spyOn(client, 'requestViaMainApi').mockImplementation(async messages => {
        expect(messages.map(m => m.content).join('\n')).toContain('合成旧摘要');
        await emit('GENERATION_STARTED', 'normal');
        ctx.chat.push(message(true, '第三轮输入'), message(false, '第三轮正在生成'));
        ctx.streamingProcessor = { messageId: 5, isFinished: false, isStopped: false };
        await emit('CHARACTER_MESSAGE_RENDERED', 5);
        return '{"summary":"第二轮已保存摘要"}';
    });
    try {
        await runSummary(3, { checkResummary: false });
        expect(engineState.lastError).toBe('');
        expect(ctx.chat[3].extra!.bbs_leaf!.text).toBe('第二轮已保存摘要');
        expect((await capture(lib, prior.branch.id)).refs).toHaveLength(4);
        await expect(syncDaily()).rejects.toThrow('暂不归档');
    } finally { flushLeavesNow(); }
});

test('large archived summary evidence does not parse or stringify whole historical bodies on request and response', async () => {
    const emit = bindFinalityEvents();
    ctx.chat[0].mes = 'large-source-marker-' + '合成正文'.repeat(100_000);
    await syncDaily();
    let copies = 0;
    const stringify = JSON.stringify, parse = JSON.parse;
    const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation(((...args: any[]) => {
        const value = (stringify as any)(...args);
        if (value?.length > 100_000 && value.includes('large-source-marker-')) copies++;
        return value;
    }) as typeof JSON.stringify);
    const parseSpy = vi.spyOn(JSON, 'parse').mockImplementation(((text: string, reviver?: any) => {
        if (text.length > 100_000 && text.includes('large-source-marker-')) copies++;
        return parse(text, reviver);
    }) as typeof JSON.parse);
    try {
        const before = await captureSummaryEvidence([0, 1]);
        expect(() => assertSummaryEvidence(before)).not.toThrow();
        expect(copies).toBe(0);
        await emit('GENERATION_STARTED', 'normal');
        ctx.chat.push(message(true, '新输入'), message(false, '流式候选'));
        ctx.streamingProcessor = { messageId: 3, isFinished: false, isStopped: false };
        await emit('CHARACTER_MESSAGE_RENDERED', 3);
        copies = 0; // Lifecycle invalidation is separate from summary/source checks.
        const after = await captureSummaryEvidence([0, 1]);
        for (let i = 0; i < 10; i++) {
            canonicalLeaves(); bridge.dailyTableText(); bridge.currentEventHints(); bridge.summaryAllowed('legacy-leaf');
        }
        expect(() => assertSummaryEvidence(after)).not.toThrow();
        expect(copies).toBe(0);
        ctx.chat[0].mes += '编辑';
        expect(() => assertSummaryEvidence(after)).toThrow('已改变');
    } finally { stringifySpy.mockRestore(); parseSpy.mockRestore(); }
});

test('summary event hints reuse the exact captured prefix without rereading archived bodies', async () => {
    const { eventHintsBefore } = await import('./events');
    const view = await syncDaily();
    await editEvent(lib, view, null, { title: '已发生的历史事件', status: 'open', keywords: [] },
        { memory: view.memories[0].id, active: true, kind: 'reference' });
    const selected = await syncDaily();
    let bodyReads = 0;
    const transaction = lib.transaction.bind(lib);
    vi.spyOn(lib, 'transaction').mockImplementation(((stores: any, mode: any, action: any) => transaction(stores, mode, async tx => {
        const get = tx.get.bind(tx);
        tx.get = (async (store: any, key: any) => {
            if (store === 'source_bodies') bodyReads++;
            return get(store, key);
        }) as typeof tx.get;
        return action(tx);
    })) as typeof lib.transaction);
    const hints = await eventHintsBefore(lib, selected, 2);
    expect(hints.map(h => h.title)).toContain('已发生的历史事件');
    expect(bodyReads).toBe(0);
    expect(await eventHintsBefore(lib, selected, 0)).toEqual([]);
});

async function failedTableSidecar() {
    const { newTable, saveTable, readTables, parseSummaryTables, applyRows } = await import('./tables');
    const { attachTableResult, TABLE_OUTPUT_KEY } = await import('./summary-tables');
    let view = await syncDaily();
    const def = newTable(view, '失败请求回归');
    def.columns = [{ id: 'key', name: '序号', type: 'text', mode: 'replace', description: '' }];
    await saveTable(lib, view, def);
    view = await capture(lib, view.branch.id);
    const plan = parseSummaryTables([{ table_id: def.id, add: [{ key: '旧请求' }], update: [] }],
        await readTables(lib, view.branch), view.branch.id)!;
    plan.tableHead = view.branch.tableHead;
    attachTableResult(ctx.chat, 1, plan);
    await applyRows(lib, view, (await lib.get<any>('custom_table_defs', def.id))!,
        [{ row_id: null, values: { key: '已补齐' } }], false);
    await syncDaily();
    expect(dailyState.tableError).toContain('历史已改变');
    return { TABLE_OUTPUT_KEY, saved: ctx.chat[1].extra![TABLE_OUTPUT_KEY] };
}
test('failed table sidecar settles revision-driven UI refresh instead of looping full archives', async () => {
    await failedTableSidecar();
    const { watch, nextTick } = await import('vue');
    let notifications = 0;
    const stop = watch(() => dailyState.revision, () => {
        if (++notifications <= 4) void syncDaily();
    });
    const revision = dailyState.revision, tableRevision = dailyState.tableRevision;
    const captureSpy = vi.spyOn(canonical, 'capture');
    vi.mocked(ctx.saveMetadata).mockClear(); vi.mocked(ctx.saveChat).mockClear();
    try {
        for (let i = 0; i < 5; i++) { await syncDaily(); await nextTick(); }
        expect(notifications).toBe(0);
        expect(dailyState.revision).toBe(revision);
        expect(dailyState.tableRevision).toBe(tableRevision);
        expect(captureSpy).not.toHaveBeenCalled();
        expect(ctx.saveMetadata).not.toHaveBeenCalled(); expect(ctx.saveChat).not.toHaveBeenCalled();
        expect(dailyState.tableError).toContain('历史已改变');
    } finally { stop(); }
});

test('summary-generated variable annotations do not roll back a manual table deletion or block the next table result', async () => {
    const { newTable, saveTable, applyRows } = await import('./tables');
    const { runSummary, engineState } = await import('@/memory/engine');
    const { flushLeavesNow } = await import('@/memory/store');
    let view = await syncDaily();
    const def = newTable(view, '删除后继续填表');
    def.columns = [{ id: 'key', name: '序号', type: 'text', mode: 'replace', description: '' }];
    await saveTable(lib, view, def); view = await syncDaily();
    await applyRows(lib, view, (await lib.get<any>('custom_table_defs', def.id))!, [{ row_id: null, values: { key: '旧行' } }], false);
    view = await syncDaily();
    const record = (await lib.all<any>('custom_table_rows'))[0];
    await applyRows(lib, view, (await lib.get<any>('custom_table_defs', def.id))!, [{ row_id: record.id, values: {}, delete: true }], false);
    await bridge.refreshDailyTables();
    ctx.name1 = 'User'; ctx.name2 = 'Character'; ctx.saveMetadataDebounced = vi.fn();
    const oldMode = api.apiSettings.summaryOnlyMode;
    api.apiSettings.summaryOnlyMode = false;
    vi.spyOn(api, 'engineActiveHere').mockReturnValue(true);
    vi.spyOn(api, 'getChannelForTask').mockReturnValue(null);
    vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
    vi.spyOn(client, 'requestViaMainApi').mockResolvedValue(JSON.stringify({ summary: '新摘要',
        vars: [{ op: 'set', path: 'test', value: '新变量' }],
        customTables: [{ table_id: def.id, add: [{ key: '新行' }], update: [] }] }));
    try {
        await runSummary(1, { checkResummary: false });
        expect(engineState.lastError).toBe('');
        expect(ctx.chat[1].mes).toContain('bbs_vars');
        await syncDaily();
        expect(dailyState.tableError).toBe('');
        expect((await lib.all<any>('custom_table_rows')).filter(r => !r.deleted).map(r => r.values.key)).toEqual(['新行']);
    } finally { api.apiSettings.summaryOnlyMode = oldMode; flushLeavesNow(); }
});

test.each([false, true])('explicit conflict choice applies one version and stops old requests (incoming=%s)', async incoming => {
    await failedTableSidecar();
    const preview = await bridge.previewTableConflict(1);
    expect(preview.before.flatMap(t => t.rows.map(r => r.values.key))).toEqual(['已补齐']);
    expect(preview.proposed?.flatMap(t => t.rows.map(r => r.values.key))).toEqual(['旧请求']);
    await bridge.resolveTableConflict(preview, incoming);
    expect(dailyState.tableError).toBe('');
    expect(bridge.tableConflicts.value).toHaveLength(0);
    expect((await lib.all<any>('custom_table_rows')).filter(r => !r.deleted).map(r => r.values.key))
        .toEqual([incoming ? '旧请求' : '已补齐']);
    expect(ctx.chat[1].extra!.bbs_leaf!.text).toBe('合成旧摘要');
    await syncDaily();
    expect(dailyState.tableError).toBe('');
    await expect(exportLibrary(lib)).resolves.toBeDefined();
});
test('conflict preview cannot override later edits or a changed chat; save failure retains the pending result', async () => {
    const { TABLE_OUTPUT_KEY, saved } = await failedTableSidecar();
    const preview = await bridge.previewTableConflict(1);
    vi.mocked(ctx.saveChat).mockRejectedValueOnce(new Error('save failed'));
    await expect(bridge.resolveTableConflict(preview, false)).rejects.toThrow('save failed');
    expect(ctx.chat[1].extra![TABLE_OUTPUT_KEY]).toBe(saved);
    const branch = (await dailyBranch())!;
    await lib.transaction(['branches'], 'readwrite', tx => tx.put('branches', { ...branch, epoch: branch.epoch + 1 } as typeof branch));
    await expect(bridge.resolveTableConflict(preview, true)).rejects.toThrow('已改变');
    ctx.getCurrentChatId = () => 'other';
    await expect(bridge.resolveTableConflict(preview, false)).rejects.toThrow('已改变');
});

test.each(['single', 'subtree'])('deleting summaries removes pending table results without applying them (%s)', async mode => {
    const { TABLE_OUTPUT_KEY } = await failedTableSidecar();
    const { deleteLeafAt, deleteSummarySubtrees } = await import('@/memory/apply');
    const { flushLeavesNow } = await import('@/memory/store');
    const before = await lib.all('custom_table_rows');
    try {
        if (mode === 'single') expect(deleteLeafAt(1)).toBe(true);
        else expect(deleteSummarySubtrees([ctx.chat[1].extra!.bbs_leaf!.id]).leaves).toBe(1);
        expect(ctx.chat[1].extra![TABLE_OUTPUT_KEY]).toBeUndefined();
        await syncDaily();
        expect(dailyState.tableError).toBe('');
        expect(await lib.all('custom_table_rows')).toEqual(before);
    } finally { flushLeavesNow(); }
});


async function completedTail(emit: Awaited<ReturnType<typeof nativeEditFixture>>['emit']) {
    await emit('GENERATION_STARTED', 'normal');
    const reply = Object.assign(message(false, '初稿'), { swipe_id: 0, swipes: ['初稿'], swipe_info: [{ extra: {} }] });
    ctx.chat.push(message(true, '问题'), reply);
    ctx.streamingProcessor = { messageId: 3, isFinished: true, isStopped: false };
    await emit('GENERATION_ENDED'); await emit('MESSAGE_RECEIVED', 3); ctx.streamingProcessor = null;
    await syncDaily();
    return reply;
}

test('one native click survives unrelated updates, taps, slow rendering and duplicate UPDATED with one background archive', async () => {
    const { emit, click, tap, close } = await nativeEditFixture();
    try {
        const reply = await completedTail(emit);
        const save = vi.spyOn(canonical, 'synchronize'), read = vi.spyOn(bridge, 'syncedEditReview');
        const { ReplyFinality } = await import('./reply-finality');
        const checks = vi.spyOn(ReplyFinality.prototype, 'assertArchivable');
        click(3, '修订'); reply.mes = reply.swipes[0] = '修订';
        await emit('MESSAGE_EDITED', 3); tap();
        await emit('MESSAGE_UPDATED', 1);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);
        await Promise.all([emit('MESSAGE_UPDATED', 3), emit('MESSAGE_UPDATED', 3)]);
        clock.mockRestore();
        expect(reply.extra!.mnemosyne_reply_finality_v1).toMatchObject({ state: 'edited', swipe: 0 });
        expect(reply.swipe_info[0].extra).toMatchObject({ mnemosyne_reply_finality_v1: reply.extra!.mnemosyne_reply_finality_v1 });
        await vi.waitFor(() => expect(dailyState.pending).toBe(false));
        await serializeDailyActivation(async () => {});
        expect(summaryEditPrompt.open).toBe(false);
        expect(save).toHaveBeenCalledTimes(1); expect(read).not.toHaveBeenCalled();
        expect(checks).toHaveBeenCalledTimes(2); // Ordinary publish checks before and after binding, no editor sync.
        const view = await capture(lib, dailyState.branch);
        expect(view.sources.get(view.refs[3].revision)?.content).toBe('修订');
        expect(view.memories).toHaveLength(1);
    } finally { close(); }
});

test('a transformed native save stays blocked without an empty prompt and can be reviewed exactly once after reopening', async () => {
    const { emit, click, close } = await nativeEditFixture();
    try {
        const reply = await completedTail(emit);
        click(3, '{{user}}'); reply.mes = reply.swipes[0] = '替换后的正文';
        await emit('MESSAGE_EDITED', 3); await emit('MESSAGE_UPDATED', 3);
        await vi.waitFor(() => expect(bridge.dailyReplyBlocker.value?.reason).toBe('changed'));
        expect(summaryEditPrompt).toMatchObject({ open: false, draft: null });
        ctx.chat = structuredClone(ctx.chat); await emit('CHAT_CHANGED');
        await expect(syncDaily()).rejects.toThrow('暂不归档');
        const save = vi.spyOn(canonical, 'synchronize');
        vi.mocked(ctx.saveChat).mockClear();
        const preview = bridge.previewBlockedReply(bridge.dailyReplyBlocker.value!);
        expect(preview).toMatchObject({ floor: 3, swipe: 0, text: '替换后的正文' });
        expect(ctx.saveChat).not.toHaveBeenCalled();
        await preview.confirm(() => true);
        expect(ctx.saveChat).toHaveBeenCalledTimes(1); expect(save).toHaveBeenCalledTimes(1);
        expect(bridge.dailyReplyBlocker.value).toBeNull(); expect(dailyState.pending).toBe(false);
        await expect(preview.confirm(() => true)).rejects.toThrow('重新核对');
        const view = await capture(lib, dailyState.branch);
        expect(view.sources.get(view.refs[3].revision)?.content).toBe(preview.text);
        expect(view.memories).toHaveLength(1);
        expect(await lib.all('reviews')).toEqual([]);
    } finally { close(); }
});

test.each(['body', 'swipe', 'generation', 'closed', 'chat'])('review refuses a changed %s without writing a receipt', async change => {
    const { emit, close } = await nativeEditFixture();
    try {
        const reply = await completedTail(emit);
        reply.mes = '待核对甲';
        await expect(syncDaily()).rejects.toThrow('暂不归档');
        const preview = bridge.previewBlockedReply(bridge.dailyReplyBlocker.value!);
        const original = structuredClone(reply.extra);
        if (change === 'body') reply.mes = '待核对乙';
        if (change === 'swipe') reply.swipe_id++;
        if (change === 'generation') await emit('GENERATION_STARTED', 'regenerate');
        if (change === 'chat') ctx.chat = structuredClone(ctx.chat);
        await expect(preview.confirm(() => change !== 'closed')).rejects.toThrow('重新核对');
        expect(reply.extra).toEqual(original);
    } finally { close(); }
});

test.each(['macro', 'keyboard', 'auto-save'] as const)('completed reply without summary archives TT %s save once without a dialog', async mode => {
    const { emit, type, close, captureClick } = await nativeEditFixture();
    try {
        const reply = await completedTail(emit);
        const sync = vi.spyOn(canonical, 'synchronize'), review = vi.spyOn(bridge, 'syncedEditReview');
        const saved = '实际入库文字', raw = mode === 'keyboard' ? saved : '  {{user}}  ';
        type(3, raw);
        if (mode === 'auto-save') reply.mes = reply.swipes[0] = saved;
        if (mode !== 'keyboard') {
            const element = { getAttribute: () => '3', querySelector: () => editor };
            const editor = { value: raw, id: 'curEditTextarea', isConnected: true, closest: () => element };
            const button = { closest: () => element };
            captureClick!({ isTrusted: true, target: { closest: () => button } } as unknown as Event);
        }
        reply.mes = reply.swipes[0] = saved;
        await emit('MESSAGE_EDITED', 3); await emit('MESSAGE_UPDATED', 3);
        expect(reply.extra!.mnemosyne_reply_finality_v1).toMatchObject({ state: 'edited', swipe: 0 });
        await vi.waitFor(() => expect(dailyState.pending).toBe(false));
        await serializeDailyActivation(async () => {});
        const view = await capture(lib, dailyState.branch);
        expect(view.sources.get(view.refs[3].revision)?.content).toBe(saved);
        expect(sync).toHaveBeenCalledOnce(); expect(review).not.toHaveBeenCalled();
        expect(summaryEditPrompt.open).toBe(false);
    } finally { close(); }
});

test.each(['changed', 'wrong-swipe', 'error', 'aborted'])('trusted input cannot approve a %s reply by keyboard', async mode => {
    const { type, emit, close } = await nativeEditFixture();
    try {
        const reply = await completedTail(emit);
        if (mode === 'aborted') (reply.extra!.mnemosyne_reply_finality_v1 as any).state = 'aborted';
        if (mode === 'changed') reply.mes = '未经确认的修改';
        const text = mode === 'error' ? '[API Error] 合成错误' : '手动编辑';
        type(3, text);
        if (mode === 'wrong-swipe') reply.swipe_id = 1;
        reply.mes = reply.swipes[reply.swipe_id] = text;
        await emit('MESSAGE_EDITED', 3); await emit('MESSAGE_UPDATED', 3);
        await expect(syncDaily()).rejects.toThrow('暂不归档');
        expect(summaryEditPrompt.open).toBe(false);
    } finally { close(); }
});
