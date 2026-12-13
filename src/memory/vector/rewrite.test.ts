import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiSettings } from '@/api/settings';
import * as host from '@/st/context';
import type { STMessage } from '@/st/context';
import * as bridge from '@/mnemosyne/bridge';
import * as engine from '../engine';
import * as apply from '../apply';
import * as transport from './embed';
import { JAILBREAK_PROMPT } from '../prompts';
import { memory } from '../store';
import { createEmptyMemory } from '../types';
import { parseResponse, rewriteQuery } from './rewrite';

const originalSettings = JSON.parse(JSON.stringify(apiSettings));
const message = (is_user: boolean, mes: string): STMessage => ({ name: is_user ? '合成人物甲' : '合成人物乙', is_user, is_system: false, mes, extra: {} });
beforeEach(() => {
  Object.assign(memory, createEmptyMemory());
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('测试禁止真实网络请求'); }));
});
afterEach(() => {
  Object.assign(apiSettings, JSON.parse(JSON.stringify(originalSettings)));
  Object.assign(memory, createEmptyMemory());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it.each([220, 221, 359, 360, 361])('INTENT 输入 %i 字保留到360,Q仍截到220且去重', length => {
  const raw = '景'.repeat(length);
  const q = '线'.repeat(220);
  const parsed = parseResponse(`<think>INTENT: 不采用的推理</think>\n- INTENT: “${raw}”\nQ: ${q}多余\nQ: ${q}重复\nCONTEXT: {"participants":["甲"],"eventIds":["E"]}`);
  expect(parsed.intent).toBe(raw.slice(0, 360));
  expect(parsed.queries).toEqual([q]);
  expect(parsed.context).toEqual({ participants: ['甲'], planIds: [], eventIds: ['E'] });
});

it.each([
  { enabled: false, custom: '', expected: '' },
  { enabled: true, custom: '', expected: JAILBREAK_PROMPT },
  { enabled: true, custom: '  自定义核心  ', expected: '自定义核心' },
])('Query 破限开关=$enabled 时保留自定义优先级、CONTEXT/目录与重生成边界', async ({ enabled, custom, expected }) => {
  const chat = [message(true, '已发生的问题'), message(false, '已发生的答复'), message(true, '最新输入'), message(false, '本轮待替换答复')];
  vi.spyOn(host, 'getContext').mockReturnValue({ chat, name1: '合成人物甲', name2: '合成人物乙', getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) } as any);
  vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(0);
  vi.spyOn(bridge, 'currentEventHints').mockReturnValue([{ id: 'E', title: '合成事件', status: 'open' }]);
  Object.assign(apiSettings.vector.queryRewrite, { url: 'https://synthetic.invalid/v1', key: '', model: 'synthetic', retries: 0 });
  apiSettings.vector.queryRewriteJailbreak = enabled;
  apiSettings.vector.recall.rrfContextEnabled = true;
  apiSettings.prompts.jailbreak = custom;
  const send = vi.spyOn(transport, 'fetchWithTimeoutRetry').mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: {
    content: `INTENT: ${'场'.repeat(361)}\nQ: 已发生的往事\nCONTEXT: {"participants":["合成人物甲"],"eventIds":["E","不存在"]}`,
  } }] })));
  const result = await rewriteQuery();
  const messages = JSON.parse(send.mock.calls[0][1].body as string).messages;
  expect(messages.filter((m: any) => m.role === 'system')).toHaveLength(1);
  expect(messages[0].content.startsWith(expected || '你是角色扮演续写场景中的上下文规划器。')).toBe(true);
  if (!expected || custom) expect(messages[0].content).not.toContain('<nvwa_standalone_core>');
  expect(messages[0].content).toContain('可引用事项目录');
  expect(messages[0].content).toContain('合成事件');
  expect(messages.at(-1).content).toContain('CONTEXT:');
  expect(JSON.stringify(messages)).toContain('最新输入');
  expect(JSON.stringify(messages)).not.toContain('本轮待替换答复');
  expect(result.intent).toHaveLength(360);
  expect(result.context?.eventIds).toEqual(['E']);
  expect(apiSettings.prompts.jailbreak).toBe(custom);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { contextOn: false, hole: true, cutoffs: [1] },
  { contextOn: true, hole: true, cutoffs: [3, 1] },
  { contextOn: true, hole: false, cutoffs: [3] },
])('CONTEXT=$contextOn hole=$hole 只重放不同截止点，复用请求中已检查的事件目录', async ({ contextOn, hole, cutoffs }) => {
  const chat = [message(true, '第一段正文'), message(false, '中间正文'), message(true, '最新正文')];
  for (const [i, m] of chat.entries()) {
    if (i === 1 && hole) continue;
    m.extra = { bbs_leaf: { id: `synthetic-${i}`, text: '合成摘要', createdAt: 1, v: 1,
      delta: { protagonist: { aliases: ['本地主角称呼'] },
        npcs: { add: [{ name: i === 0 ? '截止前人物' : '截止后人物', aliases: ['本地人物称呼', '岚'] }] } } } };
  }
  vi.spyOn(host, 'getContext').mockReturnValue({ chat, name1: '合成主角', getRequestHeaders: () => ({}) } as any);
  vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(0);
  const derive = vi.spyOn(apply, 'deriveMemory');
  const hints = vi.spyOn(bridge, 'currentEventHints').mockReturnValue([{ id: 'sent', title: '请求前事件', status: 'open' }]);
  Object.assign(apiSettings.vector.queryRewrite, { url: 'https://synthetic.invalid/v1', model: 'synthetic' });
  apiSettings.vector.recall.localContextEnabled = contextOn;
  const send = vi.spyOn(transport, 'fetchWithTimeoutRetry').mockImplementation(async () => {
    hints.mockReturnValue([{ id: 'late', title: '请求后事件', status: 'open' }]);
    return Response.json({ choices: [{ message: { content: 'Q: 合成问题\nCONTEXT: {"participants":[],"eventIds":["sent","late"]}' } }] });
  });
  const result = await rewriteQuery(undefined, chat);
  expect(derive.mock.calls.map(call => call[1])).toEqual(cutoffs);
  expect(hints).toHaveBeenCalledTimes(contextOn ? 1 : 0);
  expect(result.context?.eventIds).toEqual(contextOn ? ['sent'] : undefined);
  const messages = JSON.parse(send.mock.calls[0][1].body as string).messages;
  const snapshot = messages.filter((m: any) => m.role !== 'system').map((m: any) => m.content).join('\n');
  expect(snapshot).toContain('截止前人物');
  expect(snapshot).toContain('本地主角称呼');
  expect(snapshot).toContain('本地人物称呼、岚');
  expect(snapshot).toContain('合成主角');
  expect(snapshot).toContain('单字别名');
  expect(snapshot).toContain('Q 和 Q* 中的人名用主名');
  expect(snapshot).toContain('PEOPLE:');
  expect(messages[0].content).toContain('PEOPLE: ["苏晚宁","陆远舟"]');
  expect(snapshot.includes('participants 只填主名')).toBe(contextOn);
  if (hole) expect(snapshot).not.toContain('截止后人物');
  else expect(snapshot).toContain('截止后人物');
});

it('PEOPLE 独立解析，保留重点 Q，缺失或损坏时不推断名单', () => {
  const body = 'INTENT: 回想往事\nQ*: 凌晨的谈话\nCONTEXT: {"participants":["甲"]}';
  const base = parseResponse(body);
  expect(base).not.toHaveProperty('queryPeople');
  for (const invalid of ['坏JSON', '{"name":"凌"}', '"凌"', '[null]']) {
    expect(parseResponse(body + '\nPEOPLE: ' + invalid)).toEqual(base);
  }
  expect(parseResponse(body + '\nPEOPLE: []')).toEqual({ ...base, queryPeople: [] });
  expect(parseResponse('<thinking>PEOPLE: ["乙"]</thinking>\n' + body + '\n- PEOPLE：["凌"," 凌 ","林秋"]'))
    .toEqual({ ...base, queryPeople: ['凌', '林秋'] });
});

it('keeps a single focus after query deduplication and ignores ambiguous or discarded markers', () => {
  const parsed = parseResponse('Q: 场地\nQ: 交接\nQ3*：交接\nQ: 人物');
  expect(parsed).toMatchObject({ queries: ['场地', '交接', '人物'], focusQueryIndex: 1 });
  expect(parseResponse('Q*: 甲\nQ*: 乙')).toEqual({ intent: '', queries: ['甲', '乙'] });
  expect(parseResponse('Q: 1\nQ: 2\nQ: 3\nQ: 4\nQ: 5\nQ: 6\nQ*: 7').focusQueryIndex).toBeUndefined();
});

it.each([
  { local: false, rrf: true, count: 1, people: true, events: false },
  { local: true, rrf: false, count: 0, people: true, events: true },
  { local: false, rrf: true, count: 0, people: false, events: false },
  { local: true, rrf: false, count: 1, people: false, events: true, weight: 0 },
  { local: true, rrf: true, count: 1, people: false, events: false, candidates: 0 },
])('本地=$local、RRF=$rrf、补位=$count 时按需请求在场名单和事件目录', async ({
  local, rrf, count, people, events, weight = .45, candidates = 20,
}) => {
  const chat = [message(true, '检索前情')];
  vi.spyOn(host, 'getContext').mockReturnValue({ chat, name1: '主角', getRequestHeaders: () => ({}) } as any);
  vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(0);
  const hints = vi.spyOn(bridge, 'currentEventHints').mockReturnValue([{ id: 'E', title: '测试事件', status: 'open' }]);
  Object.assign(apiSettings.vector.recall, { localContextEnabled: local, localParticipantWeight: weight,
    rrfContextEnabled: rrf, rrfCount: count, bm25Candidates: candidates });
  Object.assign(apiSettings.vector.queryRewrite, { url: 'https://synthetic.invalid/v1', model: 'synthetic' });
  const send = vi.spyOn(transport, 'fetchWithTimeoutRetry').mockResolvedValue(Response.json({
    choices: [{ message: { content: 'Q: 旧事\nPEOPLE: ["凌"]\nCONTEXT: {"participants":["主角"],"eventIds":["E"]}' } }],
  }));
  const result = await rewriteQuery();
  const messages = JSON.parse(send.mock.calls[0][1].body as string).messages;
  expect(messages.at(-1).content.includes('CONTEXT:')).toBe(people || events);
  expect(messages[0].content.includes('participants 只填主名')).toBe(people);
  expect(messages[0].content.includes('测试事件')).toBe(events);
  expect(hints).toHaveBeenCalledTimes(events ? 1 : 0);
  expect(result.queryPeople).toEqual(['凌']);
  expect(result.context).toEqual(people || events ? {
    participants: people ? ['主角'] : [], eventIds: events ? ['E'] : [], planIds: [],
  } : undefined);
});
