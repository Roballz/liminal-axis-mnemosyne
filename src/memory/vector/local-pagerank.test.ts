import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { LexicalIndex, type LexicalDocument, type LexicalRequest } from './bm25-index';
import type { LocalFields } from './local-signals';

const row = (id: string, tags: Partial<LocalFields> = {}, text = '旧记录'): LexicalDocument =>
  ({ id, text, tags: { eventIds: [], ...tags } });
const request = (): LexicalRequest => ({
  database: crypto.randomUUID(), scope: 'chat:A', queries: ['XJ42'], topK: 8, exclude: [],
  documents: [
    row('seed', { eventIds: ['E'] }, '编号 XJ42'), row('bridge', { eventIds: ['E'], hooks: ['残缺印章'] }),
    row('past', { concepts: ['残缺印章'], participants: ['林秋'] }), row('third', { mentioned: ['林秋'] }),
    row('other', { concepts: ['无关'] }),
  ], local: { events: [{ id: 'E', title: '失窃案' }] },
});
const ids = (result: Awaited<ReturnType<LexicalIndex['search']>>) => result.hits.map(h => h.id);

it('两轮沿事件、伏笔找回无同词的前情，不继续走第三轮，不伪造分词命中', async () => {
  const req = request(), index = new LexicalIndex();
  const result = await index.search(req);
  expect(ids(result)).toEqual(['seed', 'bridge', 'past']);
  expect(result.hits[1].reasons).toEqual([expect.stringMatching(/^PageRank 事件 失窃案 \+/)]);
  expect(result.hits[2].reasons).toEqual([expect.stringMatching(/^PageRank 概念或伏笔 残缺印章 \+/)]);
  expect(result.hits[1].score).toBeGreaterThan(result.hits[2].score);
  expect((await index.search({ ...req, queries: ['XJ42', 'XJ42'] })).hits).toEqual(result.hits);
  expect(ids(await index.search({ ...req, topK: 4 }))).toEqual(['seed', 'bridge']);
  const off = await index.search({ ...req, local: { pageRankEnabled: false } });
  expect(ids(off)).toEqual(['seed']);
  // 第一轮两条事件边平分 0.72，起点另有 0.28 重启。第二轮中间摘要将 26% 传给概念。
  const bridge = .72 * (.28 + .36) / 2;
  const past = .72 * .36 * .26 / (1 + 1.25);
  const bonus = (mass: number) => .22 * off.hits[0].score * mass / (mass + .62 * bridge);
  expect(result.hits[1].score).toBeCloseTo(bonus(bridge), 8);
  expect(result.hits[2].score).toBeCloseTo(bonus(past), 8);
  expect(ids(await index.search({ ...req, queries: ['nohit'] }))).toEqual([]);
  expect(ids(await index.search({ ...req, exclude: ['seed'] }))).toEqual([]);
  expect(ids(await index.search({ ...req, exclude: ['bridge'] }))).toEqual(['seed']);
  expect(ids(await index.search({ ...req, queries: ['nohit'], local: { context: {
    participants: [], eventIds: ['E'], planIds: [],
  } } }))).toEqual(['bridge', 'seed']);
  await index.flushPending();
});

it('大量同分匹配不按内部 ID 任取扩散起点，单字分词也不触发扩散', async () => {
  const req = request(), index = new LexicalIndex();
  req.documents = Array.from({ length: 7 }, (_, i) => row(String(i), { eventIds: ['E' + i] }, 'XJ42'));
  req.documents.push(row('past', { eventIds: ['E0'] }, '字'));
  const equal = await index.search(req);
  expect(ids(equal)).toEqual(['0', '1', '2', '3', '4', '5', '6']);
  expect(ids(await index.search({ ...req, queries: ['字'] }))).toEqual(['past']);
  await index.flushPending();
});

it('截取本地榜之前调整同分顺序，孤点不因重启概率加分', async () => {
  const req = request(), index = new LexicalIndex();
  req.documents = [row('A', {}, 'XJ42'), row('B', { eventIds: ['E'] }, 'XJ42'), row('C', { eventIds: ['E'] }, 'XJ42')];
  const off = await index.search({ ...req, local: { pageRankEnabled: false } });
  expect(ids(off)).toEqual(['A', 'B', 'C']);
  const on = await index.search(req);
  expect(ids(on)).toEqual(['B', 'C', 'A']);
  expect(on.hits[2]).toEqual(off.hits[0]);
  expect(on.hits[0].score).toBeLessThanOrEqual(off.hits[0].score * 1.22);
  expect(ids(await index.search({ ...req, topK: 1 }))).toEqual(['B']);
  await index.flushPending();
});

it('高频主角、重名别名、单字别名与未确认单字主名都不能把无关剧情连进图', async () => {
  const req = request(), index = new LexicalIndex();
  req.local = { people: [{ name: '林秋', aliases: ['小秋', '馆长', '秋'] }, { name: '陈夏', aliases: ['馆长'] }, { name: '凌' }] };
  req.documents = [
    row('A', { participants: ['常客', '馆长', '凌', '秋', '小秋'] }, 'XJ42'),
    row('B', { mentioned: ['林秋'] }), row('C', { participants: ['馆长', '常客'] }),
    row('D', { participants: ['秋', '常客'] }), row('E', { participants: ['凌', '常客'] }),
    row('F', { concepts: ['小秋'] }), row('G', { eventIds: ['小秋'] }),
  ];
  const result = await index.search(req);
  expect(ids(result)).toEqual(['A', 'B']);
  expect(result.hits[1].reasons?.[0]).toContain('PageRank 人物 林秋');
  const delta = { ...req, documents: [], removed: [] };
  expect(ids(await index.search({ ...delta, local: { people: [] } }))).toEqual(['A', 'C']);
  await index.flushPending();
});

it('按当前索引增量改边，冷启动和跨分支均不复用过期关联', async () => {
  const req = request(), index = new LexicalIndex();
  const initial = await index.search(req);
  await index.flushPending();
  const cold = new LexicalIndex();
  expect((await cold.search(req)).hits).toEqual(initial.hits);
  const edited = row('bridge', { eventIds: ['E'] });
  expect(ids(await cold.search({ ...req, documents: [edited], removed: [] }))).toEqual(['seed', 'bridge']);
  await cold.flushPending();
  req.documents[1] = edited;
  const restored = new LexicalIndex();
  expect(ids(await restored.search(req))).toEqual(['seed', 'bridge']);
  expect(ids(await restored.search({ ...req, documents: [], removed: ['bridge'] }))).toEqual(['seed']);
  await restored.flushPending();
  expect(ids(await restored.search({ ...req, scope: 'chat:B', documents: [req.documents[0], row('bridge')] }))).toEqual(['seed']);
  await restored.flushPending();
});

it('热查询只读可达标签，无需重载或重写索引', async () => {
  const storage = { load: vi.fn(async () => undefined), save: vi.fn(async () => {}) };
  const req = request(), index = new LexicalIndex(storage);
  const unrelated = Array.from({ length: 200 }, (_, i) => row('extra' + i, { participants: ['常客'] }));
  req.documents.push(...unrelated);
  await index.search(req); await index.flushPending();
  const read = vi.spyOn(unrelated[0].tags!, 'participants', 'get');
  expect(ids(await index.search({ ...req, documents: [], removed: [] }))).toEqual(['seed', 'bridge', 'past']);
  expect(read).not.toHaveBeenCalled();
  await index.flushPending();
  expect(storage.load).toHaveBeenCalledOnce(); expect(storage.save).toHaveBeenCalledOnce();
});
