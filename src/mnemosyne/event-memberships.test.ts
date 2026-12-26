import { afterEach, expect, test, vi } from 'vitest';
import { batchFixture, fixture, observation, output } from './fixtures';
import { capture, synchronize } from './canonical';
import { commitEventBatch, eventView, editEvent, prepareEventBatch, setEventArchived } from './events';
import { Transaction } from './db';
import { sourceNeutralChanges } from './change-journal';
import { membershipProjection, parseFloorRanges, saveMemberships } from './event-memberships';
import { exportLibrary, restoreLibrary } from './migration';
afterEach(() => vi.restoreAllMocks());
const empty = { title: '合成事项', status: 'open', keywords: [] };

test('one atomic operation creates an empty-overview chain and joins a deduplicated batch without body reads', async () => {
  const { lib, view } = await fixture(4);
  const get = vi.spyOn(Transaction.prototype, 'get');
  const result = await saveMemberships(lib, view, { mode: 'add', memories: [view.memories[0].id, view.memories[1].id, view.memories[0].id], eventIds: [], newTitle: '  归还玉佩  ' });
  expect(result).toMatchObject({ added: 2, removed: 0, already: 0 }); expect(result.created).toBeTruthy();
  expect(get.mock.calls.some(([store]) => store === 'source_bodies' || store === 'source_revisions')).toBe(false);
  const current = await capture(lib, view.branch.id), card = (await eventView(lib, current)).cards[0];
  expect(current.branch.epoch).toBe(view.branch.epoch + 1); expect(card.members).toHaveLength(2);
  expect(card.meta).toMatchObject({ title: '归还玉佩', overview: '', summarized: [], refs: [], latestProgress: null });
  expect(card.members.every(m => m.active && m.locked && m.origin === 'manual' && m.cutoff === view.cutoff)).toBe(true);
  expect(await lib.all('event_progress')).toHaveLength(0);
  lib.close();
});
test('single-summary replacement adds and removes multiple chains together; unaffected other summaries remain', async () => {
  const { lib, view } = await fixture(3);
  const a = await saveMemberships(lib, view, { mode: 'add', memories: view.memories.map(m => m.id), eventIds: [], newTitle: '甲链' });
  let next = await capture(lib, view.branch.id);
  const b = await editEvent(lib, next, null, { ...empty, title: '乙链' });
  next = await capture(lib, view.branch.id);
  const result = await saveMemberships(lib, next, { mode: 'replace', memories: [view.memories[0].id], eventIds: [b], newTitle: '丙链' });
  expect(result).toMatchObject({ added: 2, removed: 1 });
  const latest = await capture(lib, view.branch.id), cards = (await eventView(lib, latest)).cards;
  expect(latest.branch.epoch).toBe(next.branch.epoch + 1);
  expect(cards.find(c => c.chain.id === a.created)!.members).toHaveLength(2);
  expect(cards.find(c => c.chain.id === b)!.members[0].memory).toBe(view.memories[0].id);
  expect(cards.find(c => c.chain.id === result.created)!.members[0].memory).toBe(view.memories[0].id);
  lib.close();
});
test('repeat joins are no-op and do not create metadata/history churn', async () => {
  const { lib, view } = await fixture(2);
  const first = await saveMemberships(lib, view, { mode: 'add', memories: [view.memories[0].id], eventIds: [], newTitle: '已存在' });
  const next = await capture(lib, view.branch.id), before = await exportLibrary(lib);
  expect(await saveMemberships(lib, next, { mode: 'add', memories: [view.memories[0].id], eventIds: [first.created!] })).toEqual({ added: 0, removed: 0, already: 1, created: null });
  expect((await exportLibrary(lib)).data).toEqual(before.data); lib.close();
});
test('cancellation at the final guard aborts every chain, membership and branch update', async () => {
  const { lib, view } = await fixture(4), before = await exportLibrary(lib);
  let calls = 0;
  await expect(saveMemberships(lib, view, { mode: 'add', memories: view.memories.map(m => m.id), eventIds: [], newTitle: '不应出现' }, () => ++calls === 1)).rejects.toThrow('未保存');
  expect((await exportLibrary(lib)).data).toEqual(before.data); lib.close();
});
test('stale previews and cross-branch target IDs are rejected without partial changes', async () => {
  const { lib, view } = await fixture(2);
  const first = await saveMemberships(lib, view, { mode: 'add', memories: [view.memories[0].id], eventIds: [], newTitle: '原链' });
  await expect(saveMemberships(lib, view, { mode: 'add', memories: [view.memories[1].id], eventIds: [first.created!] })).rejects.toThrow('已改变');
  const other = await synchronize(lib, observation(1, 'other'));
  await expect(saveMemberships(lib, await capture(lib, other.id), { mode: 'add', memories: [(await capture(lib, other.id)).memories[0].id], eventIds: [first.created!] })).rejects.toThrow('不属于当前分支');
  expect(await lib.all('event_memberships')).toHaveLength(1); lib.close();
});
test('source-invalid summaries cannot join new chains but can unlink retained memberships', async () => {
  const { lib, view, input } = await fixture(2);
  const first = await saveMemberships(lib, view, { mode: 'add', memories: [view.memories[0].id], eventIds: [], newTitle: '保留链' });
  input.messages[1].content += ' 新的事实变化'; await synchronize(lib, input);
  const next = await capture(lib, view.branch.id), data = await eventView(lib, next);
  expect(data.validity.get(next.memories[0].id)).toBe('needs_review');
  const badges = membershipProjection(next, data.cards);
  expect(badges.get(next.memories[0].hostId)).toEqual([expect.objectContaining({ id: first.created, needsReview: true })]);
  await expect(saveMemberships(lib, next, { mode: 'add', memories: [next.memories[0].id], eventIds: [], newTitle: '不许新增' })).rejects.toThrow('只能解除');
  expect((await saveMemberships(lib, next, { mode: 'replace', memories: [next.memories[0].id], eventIds: [] })).removed).toBe(1);
  expect((await eventView(lib, await capture(lib, view.branch.id))).cards[0].members).toHaveLength(0); lib.close();
});
test('family resolution and archived badges survive summary revisions; recall event tags are not memberships', async () => {
  const { lib, view, input } = await fixture(2);
  const first = await saveMemberships(lib, view, { mode: 'add', memories: [view.memories[0].id], eventIds: [], newTitle: '原链' });
  await setEventArchived(lib, await capture(lib, view.branch.id), first.created!, true);
  input.memories[0].content += '手工修订';
  input.memories[1].tags = { version: 1, planIds: [], eventIds: [first.created!] };
  await synchronize(lib, input);
  const next = await capture(lib, view.branch.id), cards = (await eventView(lib, next)).cards;
  expect(next.memories[0].id).not.toBe(view.memories[0].id);
  const badges = membershipProjection(next, cards);
  expect(badges.get(next.memories[0].hostId)).toEqual([expect.objectContaining({ id: first.created, archived: true })]);
  expect(badges.has(next.memories[1].hostId)).toBe(false);
  expect((await saveMemberships(lib, next, { mode: 'add', memories: [next.memories[0].id], eventIds: [first.created!] })).already).toBe(1);
  expect(await lib.all('event_memberships')).toHaveLength(1); lib.close();
});
test('batch addition preserves memberships in other chains and rejects batch replacement/multiple targets', async () => {
  const { lib, view } = await fixture(2);
  const a = await saveMemberships(lib, view, { mode: 'add', memories: [view.memories[0].id], eventIds: [], newTitle: '甲' });
  let next = await capture(lib, view.branch.id);
  const b = await editEvent(lib, next, null, { ...empty, title: '乙' }); next = await capture(lib, view.branch.id);
  await expect(saveMemberships(lib, next, { mode: 'replace', memories: next.memories.map(m => m.id), eventIds: [b] })).rejects.toThrow('一次只');
  await expect(saveMemberships(lib, next, { mode: 'add', memories: next.memories.map(m => m.id), eventIds: [a.created!, b] })).rejects.toThrow('一条目标链');
  await saveMemberships(lib, next, { mode: 'add', memories: next.memories.map(m => m.id), eventIds: [b] });
  const cards = (await eventView(lib, await capture(lib, view.branch.id))).cards;
  expect(cards.find(c => c.chain.id === a.created)!.members).toHaveLength(1);
  expect(cards.find(c => c.chain.id === b)!.members).toHaveLength(2); lib.close();
});
test('membership additions use existing package schema and survive full export/restore', async () => {
  const { lib, view } = await fixture(2);
  await saveMemberships(lib, view, { mode: 'add', memories: view.memories.map(m => m.id), eventIds: [], newTitle: '备份事件' });
  const pack = await exportLibrary(lib), restored = await restoreLibrary(pack, false);
  expect((await exportLibrary(restored)).data).toEqual(pack.data);
  expect((await eventView(restored, await capture(restored, view.branch.id))).cards[0].members).toHaveLength(2);
  restored.close(); lib.close();
});
test('floor ranges support separated ranges, Unicode commas and duplicates without inventing summary counts', () => {
  expect([...parseFloorRanges('100-102,180，#101、200 – 201', 210)!]).toEqual([100, 101, 102, 180, 200, 201]);
  expect(parseFloorRanges(' ', 210)).toBeNull();
  for (const input of ['150-100', '1,9999', 'word', '-1', '1.5', '1-2-3']) {
    expect(() => parseFloorRanges(input, 210)).toThrow();
  }
});

async function linkedChains() {
  const { lib, view, input } = await fixture(5);
  const ids = view.memories.map(m => m.id);
  const read = () => capture(lib, view.branch.id);
  const add = async (newTitle: string, memories: string[]) => (await saveMemberships(lib, await read(),
    { mode: 'add', newTitle, memories, eventIds: [] })).created!;
  const a = await add('甲', ids.slice(0, 3)), b = await add('乙', ids.slice(2, 4)), c = await add('丙', [ids[0], ids[4]]);
  const cards = async () => new Map((await eventView(lib, await read())).cards.map(card => [card.chain.id, card]));
  const members = async (chain: string) => (await cards()).get(chain)!.members.map(m => m.memory);
  return { lib, input, ids, read, a, b, c, cards, members };
}

test('split updates source and new chain in one epoch; old text is retained for review, not passed as current', async () => {
  const { lib, ids, read, a, c, cards, members } = await linkedChains();
  await editEvent(lib, await read(), a, { ...empty, title: '甲', overview: '旧概要', summarized: ids.slice(0, 3), confirmOverview: true });
  const view = await read(), get = vi.spyOn(Transaction.prototype, 'get');
  const result = await saveMemberships(lib, view, { mode: 'split', memories: [ids[2],ids[0],ids[0]], sourceIds: [a], eventIds: [], newTitle: '新链' });
  expect(get.mock.calls.some(([store]) => store === 'source_bodies')).toBe(false);
  expect(result).toMatchObject({ removed: 2, added: 2, already: 0 });
  const now = await read(), projection = await cards();
  expect(now.branch.epoch).toBe(view.branch.epoch + 1);
  expect(now.memories).toEqual(view.memories);
  expect(projection.get(a)).toMatchObject({ meta: { overview: '旧概要' }, needsReview: true });
  expect(projection.get(a)!.removedMembers!.every(m => m.locked && m.origin === 'manual')).toBe(true);
  expect(projection.get(result.created!)!.meta).toMatchObject({ title: '新链', overview: '', summarized: [] });
  expect(await members(result.created!)).toEqual([ids[0],ids[2]]);
  expect(await members(a)).toEqual([ids[1]]);
  expect(await members(c)).toEqual([ids[0], ids[4]]);
  const pack = await exportLibrary(lib), restored = await restoreLibrary(pack, false);
  expect((await exportLibrary(restored)).data).toEqual(pack.data);
  restored.close(); lib.close();
});

test('copy and move handle duplicates independently, unlink touches only its source', async () => {
  const { lib, ids, read, a,b,c,members } = await linkedChains();
  const selection = { memories: [ids[0],ids[2]], sourceIds: [a], eventIds: [b] };
  expect(await saveMemberships(lib, await read(), { ...selection, mode: 'copy' })).toMatchObject({ added: 1, removed: 0, already: 1 });
  const epoch = (await read()).branch.epoch;
  expect(await saveMemberships(lib, await read(), { ...selection, mode: 'copy' })).toMatchObject({ added: 0, removed: 0, already: 2 });
  expect((await read()).branch.epoch).toBe(epoch);
  expect(await members(a)).toEqual(ids.slice(0,3));
  expect(await saveMemberships(lib, await read(), { ...selection, mode: 'move' })).toMatchObject({ added: 0, removed: 2, already: 2 });
  expect(await members(a)).toEqual([ids[1]]);
  expect(await members(b)).toEqual([ids[0],ids[2],ids[3]]);
  await saveMemberships(lib, await read(), { mode: 'unlink', memories: [ids[0],ids[3]], sourceIds: [b], eventIds: [] });
  expect(await members(b)).toEqual([ids[2]]);
  expect(await members(c)).toEqual([ids[0],ids[4]]);lib.close();
});

test('a split larger than the row cache refreshes events without invalidating unchanged summaries or tables', async () => {
  const { lib, view } = await fixture(70);
  const memories = view.memories.map(m => m.id);
  const source = (await saveMemberships(lib, view, { mode:'add', newTitle:'原链', memories, eventIds:[] })).created!;
  const before = await capture(lib, view.branch.id), projection = await eventView(lib, before);
  const version = lib.changes.version;
  const target = (await saveMemberships(lib, before, { mode:'split', newTitle:'分链',
    memories:memories.slice(0,66), sourceIds:[source], eventIds:[] }, () => true, {lib,view:before,projection,version})).created!;
  const after = await capture(lib, view.branch.id);
  expect(sourceNeutralChanges(lib.changes, version, before.branch, after.branch)).toEqual({ events:true, tables:false });
  const { cards } = await eventView(lib, after, false, undefined, false, { validity:projection.validity });
  expect(cards.find(c => c.chain.id === target)?.members).toHaveLength(66);
  expect(cards.find(c => c.chain.id === source)?.members).toHaveLength(4);
  await saveMemberships(lib, after, {mode:'copy', memories:memories.slice(0,66),sourceIds:[target],eventIds:[source]});
  expect(await saveMemberships(lib, await capture(lib, view.branch.id), {
    mode:'merge',memories:memories.slice(0,66),sourceIds:[target],eventIds:[source],
  })).toMatchObject({added:0,removed:66,already:66});
  expect(await lib.get('event_chains',target)).toBeUndefined();
  expect((await eventView(lib,await capture(lib,view.branch.id))).cards[0].members).toHaveLength(70);
  lib.close();
});

test('merge deletes only the selected sources after deduplication; cancellation rolls back all deletions and links', async () => {
  const { lib, ids, read, a,b,c,members } = await linkedChains();
  const view = await read(), pack = await exportLibrary(lib);
  const request = { mode: 'merge' as const, sourceIds: [a,b], eventIds: [c], memories: ids.slice(0,4) };
  let checks = 0;
  await expect(saveMemberships(lib, view, request, () => ++checks === 1)).rejects.toThrow('未保存');
  expect((await exportLibrary(lib)).data).toEqual(pack.data);
  await expect(saveMemberships(lib, view, { ...request, memories: ids.slice(0,3) })).rejects.toThrow('合并范围');
  await expect(saveMemberships(lib, view, { ...request, eventIds: [a] })).rejects.toThrow('同一条链');
  expect(await saveMemberships(lib, view, request)).toEqual({ added: 3, already: 1, removed: 5, created: null });
  expect((await lib.all('event_chains')).map(chain => chain.id)).toEqual([c]);
  for (const store of ['event_revisions','event_memberships','event_progress'] as const) {
    for (const source of [a,b]) expect(await lib.all(store,'owner',source)).toEqual([]);
  }
  expect(await members(c)).toEqual(ids);
  expect((await read()).branch.epoch).toBe(view.branch.epoch+1);lib.close();
});

test('merging an AI chain retains references and processing receipts, including after backup restore', async () => {
  const { lib, view, batch } = await batchFixture(3);
  const generated = output(batch);
  generated.events[0].members[1].kind = 'reference';
  await commitEventBatch(lib, batch, generated);
  const read = () => capture(lib, view.branch.id);
  const source = (await eventView(lib, await read())).cards[0].chain.id;
  const memories = view.memories.map(m => m.id);
  const target = await editEvent(lib, await read(), null, { ...empty, title:'目标链', overview:'保留旧稿' });
  await saveMemberships(lib, await read(), { mode:'merge', sourceIds:[source], eventIds:[target], memories });
  expect(await lib.all('event_progress','owner',source)).toEqual([]);
  expect(await prepareEventBatch(lib, await read(), 20, 48000)).toBeNull();
  const restored = await restoreLibrary(await exportLibrary(lib), false);
  const { cards } = await eventView(restored, await capture(restored, view.branch.id));
  expect(cards).toHaveLength(1);
  expect(cards[0]).toMatchObject({chain:{id:target},meta:{title:'目标链',overview:'保留旧稿'}});
  expect(cards[0].members.map(m => m.memory)).toEqual(memories);
  expect(cards[0].members[1].kind).toBe('reference');
  restored.close();lib.close();
});

test('source membership, branch epoch, target and summary validity are checked before removing anything', async () => {
  const { lib, input, ids, read, a,b,members } = await linkedChains();
  const view = await read();
  const request = { mode: 'move' as const, sourceIds: [a], eventIds: [b], memories: [ids[0],ids[1]] };
  await expect(saveMemberships(lib, view, { ...request, eventIds: [a] })).rejects.toThrow('同一条链');
  await expect(saveMemberships(lib, view, { ...request, eventIds: ['other'] })).rejects.toThrow('不属于');
  await expect(saveMemberships(lib, view, { ...request, memories: [ids[3]] })).rejects.toThrow('不在来源');
  await expect(saveMemberships(lib, view, { ...request, mode: 'split', eventIds: [], newTitle: ' ' })).rejects.toThrow('名称');
  input.messages[1].content += '来源改变'; await synchronize(lib,input);
  await expect(saveMemberships(lib, view, request)).rejects.toThrow('已改变');
  await expect(saveMemberships(lib, await read(), request)).rejects.toThrow('无效摘要');
  expect(await members(a)).toEqual(ids.slice(0,3));expect(await members(b)).toEqual(ids.slice(2,4));
  await saveMemberships(lib, await read(), { ...request, mode: 'unlink', eventIds: [] });
  expect(await members(a)).toEqual([ids[2]]);lib.close();
});
