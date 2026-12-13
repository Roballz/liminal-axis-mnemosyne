import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import MiniSearch from 'minisearch';
import { personNames } from './local-signals';
import { LexicalIndex, tokenize, type LexicalRequest } from './bm25-index';

const request = (): LexicalRequest => ({ database: crypto.randomUUID(), scope: 'chat:A',
  documents: [{ id: 'A', text: '保管银色徽章编号 XJ42' }, { id: 'B', text: '在雨夜拜访车站' }],
  queries: ['XJ42'], exclude: [], topK: 5 });

it('中文和编号分词；命中后原生 IDB 重载索引，不重新添加全库文档', async () => {
  expect(tokenize('车站 ＸＪ４２')).toEqual(expect.arrayContaining(['车站', 'xj42']));
  const req = request();
  const index = new LexicalIndex();
  expect((await index.search(req)).hits.map(h => h.id)).toEqual(['A']);
  await index.flushPending();
  const add = vi.spyOn(MiniSearch.prototype, 'add');
  try {
    const restored = await new LexicalIndex().search(req);
    expect(restored.persistent).toBe(true); expect(restored.hits.map(h => h.id)).toEqual(['A']);
    expect(add).not.toHaveBeenCalled();
  } finally { add.mockRestore(); }
});

it('编辑、删除、重复 Query、近期排除及 scope/角色隔离', async () => {
  const req = request(); const index = new LexicalIndex();
  const first = await index.search(req);
  expect((await index.search({ ...req, queries: ['XJ42', 'XJ42'] })).hits).toEqual(first.hits);
  expect((await index.search({ ...req, exclude: ['A'] })).hits).toEqual([]);
  req.documents[0].text = '徽章编号已经改为 ZZ99';
  expect((await index.search(req)).hits).toEqual([]);
  req.queries = ['ZZ99']; expect((await index.search(req)).hits[0].id).toBe('A');
  req.documents = req.documents.slice(1);
  expect((await index.search(req)).hits).toEqual([]);
  await index.flushPending();
  expect((await new LexicalIndex().search(req)).hits).toEqual([]);
  expect((await index.search({ ...request(), database: req.database, scope: 'chat:B', documents: [] })).hits).toEqual([]);
  expect((await index.search({ ...request(), documents: [] })).hits).toEqual([]);
});

it('索引持久化失败仍可本地检索，明确报告降级而不是误称已落盘', async () => {
  const tx = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(() => { throw new Error('quota'); });
  try {
    const index = new LexicalIndex(), result = await index.search(request());
    expect(result.persistent).toBe(false); expect(result.hits.map(h => h.id)).toEqual(['A']);
    await expect(index.flushPending()).rejects.toThrow('quota');
  } finally { tx.mockRestore(); }
});

it('delta search matches a full snapshot after edit, removal and insertion; cold workers require a baseline', async () => {
  const req = request(), index = new LexicalIndex();
  await index.search(req);
  const edited = { id: 'B', text: '改为 XJ42' }, added = { id: 'C', text: '保管 XJ42' };
  const delta = await index.search({ ...req, documents: [edited, added], removed: ['A'] });
  const full = await new LexicalIndex().search({ ...req, documents: [edited, added] });
  expect(delta.hits).toEqual(full.hits);
  expect(delta.hits.map(hit => hit.id).sort()).toEqual(['B', 'C']);
  expect((await index.search({ ...req, documents: [], removed: [] })).hits).toEqual(full.hits);
  await expect(index.search({ ...req, scope: 'other', documents: [], removed: [] })).rejects.toThrow('初始索引');
});

it('正文无同词时，提及人物、独有别名、伏笔和真实事件仍各自产生候选', async () => {
  const req: LexicalRequest = { ...request(), documents: [
    { id: 'past', text: '归还材料', tags: { eventIds: ['E'], mentioned: ['林秋'], hooks: ['缺失的末页'] } },
    { id: 'other', text: '合上门窗', tags: { eventIds: [], participants: ['陈夏'], concepts: ['收件凭条'] } },
    { id: 'legacy', text: '林秋看过原件' },
  ], local: { people: [{ name: '林秋', aliases: ['小秋', '馆长'] }, { name: '陈夏', aliases: ['馆长', 'Ann'] }],
    events: [{ title: '遗失档案', id: 'E' }] } };
  const index = new LexicalIndex();
  const find = async (q: string) => (await index.search({ ...req, queries: [q] })).hits.map(h => h.id);
  expect(await find('小秋查过什么')).toEqual(expect.arrayContaining(['past', 'legacy']));
  const debug = (await index.search({ ...req, queries: ['小秋', '缺失的末页', '遗失档案', '收件凭条'] })).hits;
  expect(debug.find(h => h.id === 'past')?.reasons).toEqual(expect.arrayContaining(['提及 小秋→林秋', '伏笔 缺失的末页', '事件 遗失档案']));
  expect(debug.find(h => h.id === 'other')?.reasons).toContain('概念 收件凭条');
  expect(await find('馆长')).toEqual([]);
  expect(await find('Joanna')).toEqual([]);
  expect(await find('缺失的末页')).toContain('past');
  expect(await find('收件凭条')).toContain('other');
  expect(await find('遗失档案')).toEqual(['past']);
  req.local!.context = { participants: [], eventIds: ['E'], planIds: [] };
  expect(await find('无匹配')).toEqual(['past']);
  req.exclude = ['past'];
  expect(await find('遗失档案')).toEqual([]);
  await index.flushPending();
});

it('单字主名只接受结构化人物信号，保留普通词、多字人名和无名册旧标签', async () => {
  const req: LexicalRequest = { ...request(), topK: 10, documents: [
    { id: 'here', text: '递出信封', tags: { eventIds: [], participants: ['凌'] } },
    { id: 'past', text: '往日约定', tags: { eventIds: [], mentioned: ['凌'] } },
    { id: 'long', text: '图书馆', tags: { eventIds: [], participants: ['凌云'] } },
    { id: 'old', text: '翻阅笔记', tags: { eventIds: [], mentioned: ['星'] } },
    { id: 'word', text: '凌晨' }, { id: 'token', text: '凌' }, { id: 'alias', text: '阿凌' },
  ], local: { people: [{ name: '凌', aliases: ['阿凌', '冬'] }, { name: '凌云' }] } };
  const index = new LexicalIndex();
  const find = async (q: string, queryPeople?: string[], participants: string[] = []) => (await index.search({
    ...req, queries: [q], local: { ...req.local, queryPeople, context: { participants, eventIds: [], planIds: [] } },
  })).hits;
  const ids = (hits: Awaited<ReturnType<typeof find>>) => hits.map(h => h.id).sort();
  expect(ids(await find('凌晨'))).toEqual(['word']);
  expect(ids(await find('凌云'))).toEqual(['long']);
  expect(ids(await find('星空'))).toEqual([]);
  expect(ids(await find('旧闻', ['星']))).toEqual(['old']);
  expect(ids(await find('旧闻', ['冬']))).toEqual([]);
  expect(ids(await find('旧闻', [], ['凌']))).toEqual(['here']);
  const exact = await find('旧闻', ['凌']);
  expect(ids(exact)).toEqual(['alias', 'here', 'past']);
  expect(exact.find(h => h.id === 'past')?.reasons).toEqual(['提及 凌']);
  expect(await find('旧闻', ['凌', ' 凌 '], ['凌'])).toEqual(exact);
  expect(ids(await find('旧闻', ['阿凌']))).toEqual(['here', 'past']);
  expect(ids(await find('阿凌'))).toEqual(expect.arrayContaining(['here', 'past']));
  await index.flushPending();
});

it('单字别名不从正文或旧人物标签触发，也不参与双向别名分词', async () => {
  const req: LexicalRequest = { ...request(), topK: 10, documents: [
    { id: 'here', text: '递出信封', tags: { eventIds: [], participants: ['林秋'] } },
    { id: 'mentioned', text: '谈起旧事', tags: { eventIds: [], mentioned: ['林秋'] } },
    { id: 'legacy', text: '离开车站', tags: { eventIds: [], participants: ['绝'], mentioned: ['绝'] } },
    { id: 'word', text: '拒绝' }, { id: 'name', text: '林秋' }, { id: 'single', text: '绝' },
  ], local: { people: [{ name: '林秋', aliases: ['绝', '小秋'] }] } };
  const index = new LexicalIndex();
  const find = async (...queries: string[]) => (await index.search({ ...req, queries })).hits;
  expect((await find('拒绝', '绝对')).map(h => h.id)).toEqual(['word']);
  expect((await find('绝')).map(h => h.id)).toEqual(['single']);
  for (const q of ['林秋', '小秋']) {
    const hits = await find(q);
    expect(hits.map(h => h.id).sort()).toEqual(['here', 'mentioned', 'name']);
    if (q === '小秋') expect(hits.find(h => h.id === 'name')?.reasons).toContain('别名分词 小秋→林秋');
  }
  req.local!.context = { participants: ['绝'], eventIds: [], planIds: [] };
  expect(await find('无匹配')).toEqual([]);
  await index.flushPending();
});

it('单字按 Unicode 码点判断，保留同字主名与未登记的真实姓名', () => {
  const names = personNames([{ name: '林秋', aliases: [' 𠮷 ', 'Ａ', '雨', '小秋'] }, { name: '雨' }]);
  expect(names.resolve('𠮷')).toEqual([]);
  expect(names.resolve('a')).toEqual([]);
  expect(names.resolve('雨')).toEqual(['雨']);
  expect(names.resolve('云')).toEqual(['云']);
  expect(names.resolve('林秋')).toEqual(['林秋', '小秋']);
});

it('单条改标签只写差量，重开和删除后均不残留旧词', async () => {
  const req = request(), index = new LexicalIndex();
  req.queries = ['铜章']; req.documents[0].tags = { eventIds: [], hooks: ['铜章'] };
  await index.search(req); await index.flushPending();
  const serialize = vi.spyOn(MiniSearch.prototype, 'toJSON');
  try {
    const edited = { ...req.documents[0], tags: { eventIds: [], hooks: ['白瓷扣'] } };
    expect((await index.search({ ...req, documents: [edited], removed: [] })).hits).toEqual([]);
    await index.flushPending();
    expect(serialize).not.toHaveBeenCalled();
    req.documents[0] = edited; req.queries = ['白瓷扣'];
    const cold = new LexicalIndex();
    expect((await cold.search(req)).hits.map(h => h.id)).toEqual(['A']);
    const deleted = await cold.search({ ...req, documents: [], removed: ['A'] });
    expect(deleted.hits).toEqual([]); await cold.flushPending();
    expect((await new LexicalIndex().search({ ...req, documents: [req.documents[1]] })).hits).toEqual([]);
  } finally { serialize.mockRestore(); }
});

it('同场权重按比例生效，明确检索的人物不重复加分，重叠事件也只取一次', async () => {
  const index = new LexicalIndex(), req = request();
  req.queries = ['NOHIT'];
  req.documents[0].tags = { participants: ['林秋'], eventIds: ['E', 'E2'] };
  const score = async (participantWeight: number, eventIds: string[] = [], queryPeople: string[] = []) =>
    (await index.search({ ...req, local: { participantWeight, queryPeople,
      context: { participants: ['林秋'], eventIds, planIds: [] } } })).hits[0]?.score ?? 0;
  expect(await score(0)).toBe(0);
  const base = await score(.45);
  expect(base).toBeGreaterThan(0);
  expect(await score(.9)).toBeCloseTo(base * 2);
  expect(await score(.9, [], ['林秋'])).toEqual(await score(0, [], ['林秋']));
  expect(await score(0, ['E', 'E2'])).toBeCloseTo(await score(0, ['E']));
  await index.flushPending();
});
