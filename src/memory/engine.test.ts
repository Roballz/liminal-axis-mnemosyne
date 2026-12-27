import { cancelFilter, confirmFilter, filterDialog, lastFilter, resetFilter } from './floor-filter';
import * as summaryTables from '@/mnemosyne/summary-tables';
import * as bridge from '@/mnemosyne/bridge';
import { summaryResponses, summaryResponseUi } from './summary-response';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as client from '@/api/client';
import * as settings from '@/api/settings';
import * as context from '@/st/context';
import type { STContext, STMessage } from '@/st/context';
import * as notices from '@/st/toast';
import { trialFloor, recoverSummaryResponse, regenerateFloor, batchBackfill, batchState, cancelBatchBackfill, checkResummary, currentAutoSummaryPromise, currentSummaryPromise, engineState, handleGenerationIntercept, maybeSummarizePrevAi, syncHiddenNow, openingPendingFloor, planBatches, summarizeFloor as prepareSummaryFloor, summarizeSelected as prepareSelected, resummarizeNow, draftFloorCorrection, draftHigherCorrection } from './engine';
import { selectInjectionNodes } from './inject';
import { buildBatchThinking, buildResummaryPrompt, buildSummaryThinking, JAILBREAK_PROMPT, RESUMMARY_CHECKLIST, RULE_SUMMARY_COMPOSITION, SUMMARY_PROMPT } from './prompts';
import { renderSourceHints, SOURCE_HINTS_HEADER } from './sourceHints';
import { flushLeavesNow, loadMemory, memory } from './store';
import { createEmptyMemory, type LeafExtra, type SummaryDelta } from './types';

const summarizeFloor = prepareSummaryFloor;

// Existing merge tests model a user accepting a valid manual summary preview.
async function summarizeSelected(ids: string[]) {
  const result = await prepareSelected(ids);
  if (result.pending) {
    const record = summaryResponses[0];
    await recoverSummaryResponse(record, record.attempts.at(-1)!.raw!);
    return { made: 1 };
  }
  return result;
}

const message = (isUser = false, overrides: Partial<STMessage> = {}): STMessage => ({
  name: isUser ? 'User' : 'Character',
  is_user: isUser,
  is_system: false,
  mes: isUser ? 'Start the story.' : 'The first response.',
  ...overrides,
});

const leaf = (): LeafExtra => ({
  id: 'first-page',
  text: 'An existing summary.',
  delta: {},
  createdAt: 0,
  swipe: 0,
  v: 1,
});

const summary = {
  summary: 'The story begins.',
  timeStart: '2026/9/7 10:00',
  timeEnd: '2026/9/7 10:05',
};

describe('自动隐藏独立开关', () => {
  const original = { autoHideEnabled: settings.apiSettings.autoHideEnabled, autoSummaryEnabled: settings.apiSettings.autoSummaryEnabled,
    keepRecent: settings.apiSettings.keepRecent };
  afterEach(() => Object.assign(settings.apiSettings, original));

  it('关闭后仍自动摘前一层，已隐藏楼层保持原状，未隐藏楼层不注入摘要', async () => {
    Object.assign(settings.apiSettings, { autoHideEnabled: false, autoSummaryEnabled: true, keepRecent: 0 });
    const hidden = message(false, { is_system: true, extra: { bbs_hidden: true, bbs_leaf: leaf() } });
    const chat = [hidden, message(true), message(), message(true)];
    const old = JSON.stringify(hidden);
    useChat(chat);
    await maybeSummarizePrevAi(false);
    await currentSummaryPromise();
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    expect(chat[2].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(chat[2].is_system).toBe(false);
    expect(chat[2].extra?.bbs_hidden).toBeUndefined();
    expect(JSON.stringify(hidden)).toBe(old);
    expect(selectInjectionNodes([], chat).map(n => n.id)).toEqual(['first-page']);
    // Even forced synchronization and a changed keep count must preserve existing hidden floors while off.
    settings.apiSettings.keepRecent = 100;
    await syncHiddenNow(true);
    expect(JSON.stringify(hidden)).toBe(old);
  });

  it('重新开启后恢复原生隐藏同步', async () => {
    Object.assign(settings.apiSettings, { autoHideEnabled: false, autoSummaryEnabled: true, keepRecent: 0 });
    const chat = [message(false, { extra: { bbs_leaf: leaf() } }), message(true)];
    useChat(chat);
    const ctx = context.getContext()!;
    ctx.saveChat = vi.fn().mockResolvedValue(undefined);
    ctx.reloadCurrentChat = vi.fn().mockResolvedValue(undefined);
    await syncHiddenNow();
    expect(chat[0].is_system).toBe(false);
    settings.apiSettings.autoHideEnabled = true;
    await syncHiddenNow();
    expect(chat[0].is_system).toBe(true);
    expect(chat[0].extra?.bbs_hidden).toBe(true);
  });
});

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(memory, createEmptyMemory());
  engineState.lastPlanWrite = null;
  settings.apiSettings.summarySuccessPreviewEnabled = true;
  summaryResponses.splice(0);
  summaryResponseUi.selectedId = 0;
  vi.spyOn(settings, 'engineActiveHere').mockReturnValue(true);
  vi.spyOn(settings, 'getChannelForTask').mockReturnValue(null);
  vi.spyOn(client, 'mainApiAvailable').mockReturnValue(true);
  vi.spyOn(client, 'requestViaMainApi').mockResolvedValue(JSON.stringify(summary));
  vi.spyOn(context, 'getCheckWorldInfo').mockResolvedValue(null);
  vi.spyOn(notices, 'toast').mockImplementation(() => {});
});

afterEach(async () => {
  await currentSummaryPromise();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  settings.apiSettings.summarySuccessPreviewEnabled = false;
});

function useChat(chat: STMessage[]) {
  vi.spyOn(context, 'getContext').mockReturnValue({
    chat,
    name1: 'User',
    name2: 'Character',
    getCurrentChatId: () => 'opening-regression',
  } as STContext);
}

describe('摘要与总结的指定错误自动切换', () => {
  const configuredChannels = ['summary-primary', 'summary-backup', 'resummary-primary', 'resummary-backup'].map(id => ({
    ...settings.newChannel(), id, name: id, model: id, url: 'https://synthetic.invalid/v1',
  }));
  let original: Pick<settings.ApiSettings, 'channels' | 'assignments' | 'fallbacks' | 'summaryMaxRetries'>;
  beforeEach(() => {
    const { channels, assignments, fallbacks, summaryMaxRetries } = settings.apiSettings;
    original = { channels, assignments, fallbacks, summaryMaxRetries };
    Object.assign(settings.apiSettings, {
      channels: configuredChannels,
      assignments: { summary: 'summary-primary', resummary: 'resummary-primary' },
      fallbacks: {
        summary: { enabled: true, channelId: 'summary-backup' },
        resummary: { enabled: true, channelId: 'resummary-backup' },
      },
      summaryMaxRetries: 0,
    });
    settings.apiSettings.summarySuccessPreviewEnabled = false;
    vi.mocked(settings.getChannelForTask).mockImplementation(task =>
      settings.apiSettings.channels.find(channel => channel.id === settings.apiSettings.assignments[task]) ?? null);
  });
  afterEach(() => Object.assign(settings.apiSettings, original));

  it('单楼摘要切换后复用同份材料，只写入一次有效摘要', async () => {
    const chat = [message()]; useChat(chat);
    const prepareTables = vi.spyOn(summaryTables, 'prepareSummaryTables');
    const send = vi.spyOn(client, 'requestCompletion')
      .mockRejectedValueOnce(new client.ApiError('Output data may contain inappropriate content', 400))
      .mockResolvedValueOnce(JSON.stringify(summary));

    await summarizeFloor(0);

    expect(send.mock.calls.map(([channel]) => channel.id)).toEqual(['summary-primary', 'summary-backup']);
    expect(send.mock.calls[1][1]).toBe(send.mock.calls[0][1]);
    expect(prepareTables).toHaveBeenCalledOnce();
    expect(chat[0].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(summaryResponses[0]).toMatchObject({ applied: true, attempts: [{ kind: 'ok' }] });
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
  });

  it('L1 合并为 L2 使用独立的总结备用配置，保留下级来源', async () => {
    const first = leaf(), second = { ...leaf(), id: 'second-page' };
    useChat([message(false, { extra: { bbs_leaf: first } }), message(false, { extra: { bbs_leaf: second } })]);
    memory.summaries.push(
      { id: 'left-L1', text: 'First established facts.', level: 1, createdAt: 1, auto: false, childIds: [first.id] },
      { id: 'right-L1', text: 'Second established facts.', level: 1, createdAt: 2, auto: false, childIds: [second.id] },
    );
    const send = vi.spyOn(client, 'requestCompletion')
      .mockRejectedValueOnce(new client.ApiError('Output data may contain inappropriate content', 400))
      .mockResolvedValueOnce(JSON.stringify({ summary: 'Merged established facts.' }));

    expect(await summarizeSelected(['left-L1', 'right-L1'])).toEqual({ made: 1 });

    expect(send.mock.calls.map(([channel]) => channel.id)).toEqual(['resummary-primary', 'resummary-backup']);
    expect(send.mock.calls[1][1]).toBe(send.mock.calls[0][1]);
    const sent = send.mock.calls[0][1];
    expect(sent.at(-1)?.role).toBe('user');
    expect(sent.some(m => m.role === 'assistant')).toBe(false);
    expect(sent.map(m => m.content).join('\n')).not.toMatch(/thinking|预填充|prefill|检查记录/i);
    expect(memory.summaries).toHaveLength(3);
    expect(memory.summaries.at(-1)).toMatchObject({ level: 2, text: 'Merged established facts.', childIds: ['left-L1', 'right-L1'] });
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
  });

  it('首选报错前正文已改变时，来源守卫阻止备用请求和摘要写入', async () => {
    const chat = [message()]; useChat(chat);
    const send = vi.spyOn(client, 'requestCompletion').mockImplementation(async () => {
      chat[0].mes = 'Source edited while the primary request was pending.';
      throw new client.ApiError('Output data may contain inappropriate content', 400);
    });

    await summarizeFloor(0);

    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][0].id).toBe('summary-primary');
    expect(chat[0].extra?.bbs_leaf).toBeUndefined();
    expect(memory.summaries).toHaveLength(0);
    expect(engineState.lastError).toContain('已改变');
    expect(engineState.running).toBe(false);
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
  });
});

it('正常摘要把中途进展和人物标签一起落叶，不再接受计划关联或模型公开', async () => {
  const prior = leaf();
  prior.delta.plans = { add: [{ kind: 'plan', content: '找到玉佩并归还', remaining: '寻找玉佩' }] };
  const id = `plan:${prior.id}#0`;
  const chat = [message(false, { extra: { bbs_leaf: prior } }), message(true), message()];
  useChat(chat);
  vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify({ ...summary,
    plans: { update: [{ id, currentProgress: '已找到玉佩', remaining: '交还主人' }] },
    tags: { participants: ['User', 'Character'], mentioned: ['店主'], concepts: ['玉佩'], hooks: ['缺失的挂绳'], planIds: [id], eventIds: ['invented'], public: { reason: '猜测' } },
  }));
  await summarizeFloor(2);
  const saved = chat[2].extra!.bbs_leaf as LeafExtra;
  expect(saved.tags).toEqual({ version: 1, planIds: [], eventIds: [], participants: ['User', 'Character'],
    mentioned: ['店主'], concepts: ['玉佩'], hooks: ['缺失的挂绳'] });
  expect(memory.plans[0]).toMatchObject({ id, currentProgress: '已找到玉佩', remaining: '交还主人' });
  expect(memory.plans[0].relatedLeafIds).toBeUndefined();
  expect(engineState.lastPlanWrite?.text).toContain('更新 1');
  const request = JSON.stringify(vi.mocked(client.requestViaMainApi).mock.calls[0]);
  expect(request).toContain('plans.update');
  expect(request).toContain('摘要标签协议');
  for (const field of ['mentioned', 'concepts', 'hooks']) expect(request).toContain(field);
});

it('新增计划/悬念、短编号更新、了结经过实际摘要保存和重载，超长字段截取而非丢弃', async () => {
  useChat([message()]);
  const ctx = context.getContext()!;
  let stored = '';
  ctx.saveChat = vi.fn(async () => { stored = JSON.stringify(ctx.chat); });
  const reload = () => {
    flushLeavesNow(); ctx.chat = JSON.parse(stored);
    Object.assign(memory, createEmptyMemory()); loadMemory();
  };
  vi.mocked(client.requestViaMainApi).mockResolvedValueOnce(JSON.stringify({ ...summary, plans: { add: [
    { kind: 'plan', content: '约定'.repeat(70), currentProgress: '准备'.repeat(60), remaining: '去见铁匠' },
    { kind: 'suspense', content: '查清玉佩来源', currentProgress: '找到刻印', remaining: '失主是谁' },
  ] } }));
  await summarizeFloor(0); reload();
  expect(memory.plans).toHaveLength(2);
  expect(memory.plans[0].content).toHaveLength(100);
  expect(memory.plans[0].currentProgress).toHaveLength(100);
  expect(engineState.lastPlanWrite?.text).toContain('新增 2');
  expect(engineState.lastPlanWrite?.text).toContain('截取前 100 字');
  ctx.chat.push(message(true), message());
  vi.mocked(client.requestViaMainApi).mockResolvedValueOnce(JSON.stringify({ ...summary, plans: { update: [
    { id: 'p1', currentProgress: '准备好工具', remaining: '' },
    { id: 'p2', currentProgress: '问到姓氏', remaining: '具体身份' },
    { id: '#559', currentProgress: '无效编号' }, { id: 'p1' },
  ] } }));
  await summarizeFloor(2); reload();
  expect(memory.plans[0]).toMatchObject({ currentProgress: '准备好工具', remaining: '', status: 'open' });
  expect(memory.plans[1]).toMatchObject({ currentProgress: '问到姓氏', remaining: '具体身份' });
  expect(engineState.lastPlanWrite?.text).toContain('更新 2');
  expect(engineState.lastPlanWrite?.text).toContain('过滤 2 项');
  ctx.chat.push(message(true), message());
  vi.mocked(client.requestViaMainApi).mockResolvedValueOnce(JSON.stringify({ ...summary,
    plans: { resolve: [{ id: 'p1', outcome: 'done', reason: '已经兑现约定' }] },
  }));
  await summarizeFloor(4); reload();
  expect(memory.plans[0]).toMatchObject({ status: 'resolved', resolvedReason: '已经兑现约定' });
  expect(memory.plans[1].status).toBe('open');
  expect(memory.plans.every(p => !p.relatedLeafIds)).toBe(true);
});

it('只返回全部计划的关联标签不会更新计划，诊断明确模型没写指令', async () => {
  const prior = leaf();
  prior.delta.plans = { add: [{ kind: 'plan', content: '远行约定' }, { kind: 'suspense', content: '失物来源' }] };
  const ids = [0, 1].map(i => `plan:${prior.id}#${i}`);
  useChat([message(false, { extra: { bbs_leaf: prior } }), message(true), message()]);
  vi.mocked(client.requestViaMainApi).mockResolvedValueOnce(JSON.stringify({ ...summary, tags: { planIds: ids } }));
  await summarizeFloor(2);
  expect(memory.plans.map(p => p.content)).toEqual(['远行约定', '失物来源']);
  expect(memory.plans.every(p => !p.relatedLeafIds && !p.progressTime)).toBe(true);
  expect(engineState.lastPlanWrite?.text).toContain('模型未返回');
});

it('自定义摘要漏掉计划宏时补齐现有/已了结目录，并能按目录更新', async () => {
  const original = settings.apiSettings.prompts.summary;
  settings.apiSettings.prompts.summary = 'CUSTOM {{content}}';
  const prior = leaf();
  prior.delta.plans = { add: [{ kind: 'plan', content: '远行约定' }, { kind: 'suspense', content: '已经揭开的谜团' }],
    resolve: [{ id: `plan:${prior.id}#1`, outcome: 'done', reason: '查明真相' }] };
  useChat([message(false, { extra: { bbs_leaf: prior } }), message(true), message()]);
  vi.mocked(client.requestViaMainApi).mockResolvedValueOnce(JSON.stringify({ ...summary,
    plans: { update: [{ id: 'p1', currentProgress: '订好车票', remaining: '出发' }] },
  }));
  try {
    await summarizeFloor(2);
    const request = JSON.stringify(vi.mocked(client.requestViaMainApi).mock.calls[0]);
    expect(request).toContain('远行约定'); expect(request).toContain('已经揭开的谜团');
    expect(request).toContain('plan:first-page#0');
    expect(memory.plans[0].currentProgress).toBe('订好车票');
  } finally { settings.apiSettings.prompts.summary = original; }
});

describe('openingPendingFloor', () => {
  it.each([
    ['empty chat', [], -1],
    ['only the first user message', [message(true)], -1],
    ['a real greeting before the user', [message(), message(true)], 0],
    ['a response after the first user message', [message(true), message()], -1],
    ['an omitted user message before the response', [
      message(true, { extra: { bbs_omit: true } }), message(),
    ], -1],
    ['a system notice before a real greeting', [
      message(false, { is_system: true, extra: { type: 'narrator' } }), message(),
    ], 1],
    ['multiple AI messages', [message(), message(true), message()], -1],
    ['an already summarized greeting', [message(false, { extra: { bbs_leaf: leaf() } })], -1],
    ['a greeting with complete time tags', [message(false, {
      mes: `<bbs_start>${summary.timeStart}</bbs_start>Greeting<bbs_end>${summary.timeEnd}</bbs_end>`,
    })], -1],
    ['a greeting missing its end tag', [message(false, {
      mes: `<bbs_start>${summary.timeStart}</bbs_start>Greeting`,
    })], 0],
  ] as const)('%s', (_name, chat, expected) => {
    expect(openingPendingFloor([...chat])).toBe(expected);
  });
});

describe('opening generation interception', () => {
  it.each([
    ['swipe', false],
    ['regenerate', false],
    ['swipe', true],
    ['regenerate', true],
  ] as const)('does not summarize the rewritten last AI (%s, greeting=%s)', async (type, greeting) => {
    const ai = message(false, { swipe_id: 1, swipes: ['The first response.'] });
    const chat = greeting ? [ai] : [message(true), ai];
    useChat(chat);
    const before = structuredClone(chat);
    const abort = vi.fn();

    expect(await handleGenerationIntercept(type, abort)).toBe(false);

    expect(abort).not.toHaveBeenCalled();
    expect(notices.toast).not.toHaveBeenCalled();
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(chat).toEqual(before);
    expect(memory.state.time).toBeFalsy();
  });

  it('does not attach the old page summary to the new swipe', async () => {
    const ai = message(false, {
      swipe_id: 1,
      swipes: ['The first response.'],
      extra: { bbs_leaf: leaf() },
    });
    const chat = [message(true), ai];
    useChat(chat);
    const before = structuredClone(chat);

    await handleGenerationIntercept('swipe', vi.fn());

    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(notices.toast).not.toHaveBeenCalled();
    expect(chat).toEqual(before);
  });

  it.each(['normal', 'swipe', 'regenerate'])(
    'still establishes a real greeting anchor when the last message is user (%s)',
    async type => {
      const chat = [message(), message(true)];
      useChat(chat);
      const abort = vi.fn();

      expect(await handleGenerationIntercept(type, abort)).toBe(false);

      expect(abort).not.toHaveBeenCalled();
      expect(notices.toast).toHaveBeenCalledOnce();
      expect(client.requestViaMainApi).toHaveBeenCalledOnce();
      expect(chat[0].extra?.bbs_leaf).toMatchObject({
        timeStart: summary.timeStart,
        timeEnd: summary.timeEnd,
        swipe: 0,
      });
    },
  );

  it('summarizes the first generated reply normally after the next user message', async () => {
    const chat = [message(true), message(), message(true)];
    useChat(chat);

    await handleGenerationIntercept('normal', vi.fn());
    await currentSummaryPromise();

    expect(notices.toast).not.toHaveBeenCalled();
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
  });
});

describe('summary request roles', () => {
  const originalPrompts = { ...settings.apiSettings.prompts };
  const originalBatch = {
    resummaryJailbreak: settings.apiSettings.resummaryJailbreak,
    batchMaxFloors: settings.apiSettings.batchMaxFloors,
    batchMaxChars: settings.apiSettings.batchMaxChars,
  };

  beforeEach(() => {
    Object.assign(settings.apiSettings.prompts, { summary: '', resummary: '', resummary2: '' });
    Object.assign(settings.apiSettings, { batchMaxFloors: 2, batchMaxChars: 10000, resummaryJailbreak: false });
  });

  afterEach(() => {
    Object.assign(settings.apiSettings.prompts, originalPrompts);
    Object.assign(settings.apiSettings, originalBatch);
  });

  it.each([false, true])('sends single-floor instructions separately and stores only final JSON (custom=%s)', async custom => {
    if (custom) settings.apiSettings.prompts.summary = 'CUSTOM {{content}}';
    const chat = [message()];
    useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue(
      `<thinking>Source and coverage records.</thinking>{"summary":"初稿"}\n${JSON.stringify(summary)}}误加}，不输出`,
    );

    await summarizeFloor(0);

    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages[0]).toEqual({ role: 'system', content: JAILBREAK_PROMPT });
    const tail = messages.slice(-4);
    const thinking = buildSummaryThinking('User');
    expect(tail).toEqual([
      { role: 'system', content: expect.stringContaining(custom ? '【摘要时间语言铁律】' : '【物品规则】') },
      { role: 'user', content: expect.stringContaining('The first response.') },
      { role: 'system', content: expect.stringContaining(thinking.checklist) },
      { role: 'assistant', content: thinking.prefill },
    ]);
    expect(tail[0].content).not.toContain('The first response.');
    expect(tail[0].content).toContain('逐楼核对下列三个字符串数组');
    expect(tail[0].content).toContain('participants 和 mentioned 只填主名');
    expect(tail[0].content).toContain('单字别名');
    expect(tail[1].content).toContain('[M1-P1] The first response.');
    expect(tail[1].content).not.toContain('═══ 【物品规则】');
    expect(tail[1].content).not.toContain(SOURCE_HINTS_HEADER);
    expect(tail.map(m => m.content).join('\n').split(RULE_SUMMARY_COMPOSITION)).toHaveLength(custom ? 1 : 2);
    const sent = tail.map(m => m.content).join('\n');
    expect(sent.split('【检查记录与最终结果输出协议】')).toHaveLength(2);
    expect(sent).toContain('- summary字数 400-900 字。\n- 对白用双引号“”包裹。');
    if (custom) {
      expect(tail[1].content).toContain('CUSTOM');
      for (const protocol of ['【柏宝书主角档案兼容协议】', '【柏宝书时间锚点兼容协议】']) {
        expect(sent.split(protocol)).toHaveLength(2);
        expect(tail[2].content).toContain(protocol);
        expect(tail[2].content.indexOf(protocol)).toBeLessThan(tail[2].content.indexOf(thinking.checklist));
      }
    } else {
      expect(tail[2].content).toBe(thinking.checklist);
    }
    expect(chat[0].extra?.bbs_leaf?.text).toBe(summary.summary);
  });

  it('keeps one copy of each shared rule after a one-line default template edit', async () => {
    settings.apiSettings.prompts.summary = SUMMARY_PROMPT.replace('核心台词大意', '核心台词原句');
    useChat([message()]);
    await summarizeFloor(0);
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    const sent = messages.map(m => m.content).join('\n');
    expect(messages.find(m => m.role === 'user')?.content).toContain('核心台词原句');
    for (const text of ['【主角当前档案规则】', '【摘要时间语言铁律】', '【互动局势卡规则】(sceneFocus',
      '【生活小档案规则】(lifeDetails', '【检查记录与最终结果输出协议】', '400-900', '对白用双引号“”包裹。']) {
      expect(sent.split(text), text).toHaveLength(2);
    }
  });

  it('keeps correction instructions after the custom template and compatibility rules', async () => {
    settings.apiSettings.prompts.summary = 'CUSTOM {{content}}';
    useChat([message(false, { extra: { bbs_leaf: leaf() } })]);
    await draftFloorCorrection(0, () => true);
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages.at(-2)).toMatchObject({ role: 'user', content: expect.stringContaining('CUSTOM') });
    const tail = messages.at(-1)!;
    expect(tail.role).toBe('system');
    expect(tail.content).toContain('【柏宝书主角档案兼容协议】');
    expect(tail.content).toContain('- summary字数 400-900 字。\n- 对白用双引号“”包裹。\n本次仅修订本楼摘要');
    expect(tail.content).not.toContain('【检查记录与最终结果输出协议】');
  });

  it('stores structured changes alongside a brief audit and summary', async () => {
    const chat = [message(false, {
      mes: 'User enters the stone Archive. Archivist gives User the brass vault key and agrees to meet on 2026/9/10 at 10:00.',
    })];
    useChat(chat);
    const changes = {
      location: 'Archive',
      locationPath: ['Archive'],
      sceneFocus: { situation: 'User meets Archivist in the Archive.', participants: ['User', 'Archivist'] },
      items: { add: [{ name: 'Vault key', desc: 'A brass key.', qty: 1, carried: true }] },
      scenes: { add: [{ path: ['Archive'], desc: 'A stone archive.' }] },
      npcs: { add: [{ name: 'Archivist', title: 'Keeper of the archive', location: 'Archive' }] },
      plans: { add: [{ kind: 'plan', content: 'Meet Archivist.', targetTime: '2026/9/10 10:00' }] },
    } satisfies SummaryDelta;
    const text = 'User entered the Archive, received its vault key and arranged a meeting with Archivist.';
    vi.mocked(client.requestViaMainApi).mockResolvedValue(
      `<thinking>Key, place, contact and appointment recorded.</thinking>${JSON.stringify({ ...summary, summary: text, ...changes })}`,
    );

    await summarizeFloor(0);

    expect(chat[0].extra?.bbs_leaf).toMatchObject({ text, delta: changes });
    expect(memory.state).toMatchObject({
      location: changes.location, locationPath: changes.locationPath, sceneFocus: changes.sceneFocus,
    });
    expect(memory.items).toEqual([expect.objectContaining(changes.items.add[0])]);
    expect(memory.scenes).toHaveLength(1);
    expect(memory.scenes[0].desc).toBe(changes.scenes.add[0].desc);
    expect(memory.npcs).toEqual([expect.objectContaining(changes.npcs.add[0])]);
    expect(memory.plans).toEqual([expect.objectContaining(changes.plans.add[0])]);
    expect(JSON.stringify(chat[0].extra?.bbs_leaf)).not.toContain('Key, place, contact and appointment recorded.');
  });

  it.each(['\n', '\r\n'])('numbers cleaned source paragraphs without changing stored chat (newline=%j)', async newline => {
    const body = [
      '<thinking>Discarded audit.</thinking>',
      `<bbs_start>${summary.timeStart}</bbs_start>`,
      '<content>',
      'The first response.',
      '',
      ' \t',
      'The second paragraph.',
      '</content>',
      `<bbs_end>${summary.timeEnd}</bbs_end>`,
      'Discarded status panel.',
    ].join(newline);
    const chat = [message(true), message(false, { mes: body })];
    useChat(chat);

    await summarizeFloor(1);

    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    const material = vi.mocked(client.requestViaMainApi).mock.calls[0][0].at(-3)?.content ?? '';
    expect(material).toContain('【用户·User】\n[M1-P1] Start the story.');
    expect(material).toContain([
      '【角色·Character】',
      `[M2-P1] (起始时间:${summary.timeStart})`,
      '[M2-P2] <content>',
      '[M2-P3] The first response.',
      '[M2-P4] The second paragraph.',
      '[M2-P5] </content>',
      `[M2-P6] (结束时间:${summary.timeEnd})`,
    ].join('\n'));
    expect(material).not.toContain('Discarded');
    expect(material).not.toContain('[M2-P7]');
    expect(chat[0].mes).toBe('Start the story.');
    expect(chat[1].mes).toBe(body);
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
  });

  it.each([
    [false, '\n'], [false, '\r\n'], [true, '\n'], [true, '\r\n'],
  ] as const)('attaches verbatim reminders from cleaned user and AI paragraphs only (custom=%s, newline=%j)', async (custom, newline) => {
    if (custom) settings.apiSettings.prompts.summary = 'CUSTOM {{content}}';
    const userBody = '我已经搬出旧宿舍，独自住进条件更好的公寓。';
    const paragraphs = [
      '「谷口风速已经过了九级，气温降到零下三十三度。」',
      '「能见度不足三十米，红外热成像仪的探测距离会被压制在大半以内。」',
      '「风太大了，我的狙击铳很难锁定主峰高地！」',
      '「谷口两侧有暗坑，必须先放侦察蜂排查……」',
    ];
    const body = [
      '<thinking>无法使用的旧检查记录，不应进入提醒。</thinking>',
      `<bbs_start>${summary.timeStart}</bbs_start>`,
      '<content>',
      ...paragraphs,
      'The door opened.',
      '</content>',
      `<bbs_end>${summary.timeEnd}</bbs_end>`,
      '无法使用的状态栏，不应进入提醒。',
    ].join(newline);
    const chat = [message(true, { mes: userBody }), message(false, { mes: body })];
    useChat(chat);

    await summarizeFloor(1);

    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    const material = messages.at(-3)!.content;
    expect(material.split(SOURCE_HINTS_HEADER)).toHaveLength(2);
    const hints = material.split(SOURCE_HINTS_HEADER)[1];
    const expected = [
      `[M1-P1] ${userBody}`,
      ...paragraphs.map((text, index) => `[M2-P${index + 3}] ${text}`),
    ];
    for (const line of expected) {
      expect(hints.split(line)).toHaveLength(2);
      expect(material.split(SOURCE_HINTS_HEADER)[0]).toContain(line);
      expect(messages.filter(m => m.role === 'system').every(m => !m.content.includes(line))).toBe(true);
    }
    expect(hints).not.toContain('The door opened.');
    expect(material).not.toContain('不应进入提醒');
    expect(chat.map(m => m.mes)).toEqual([userBody, body]);
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
    if (custom) expect(material).toContain('CUSTOM 【用户·User】');
  });

  it('does not select reminder sources from history or later turns', async () => {
    const history = '历史记录：旧设备无法使用。';
    const future = '未来消息：设备已经恢复正常。';
    const body = '本届联赛参赛者中最强的学生是二转巅峰。';
    const chat = [
      message(false, { extra: { bbs_leaf: { ...leaf(), text: history } } }),
      message(true),
      message(false, { mes: body }),
      message(false, { mes: future }),
    ];
    useChat(chat);

    await summarizeFloor(2);

    const material = vi.mocked(client.requestViaMainApi).mock.calls[0][0].at(-3)!.content;
    const hints = material.split(SOURCE_HINTS_HEADER)[1];
    expect(material).toContain(history);
    expect(hints).toContain(`[M3-P1] ${body}`);
    expect(hints).not.toContain(history);
    expect(hints).not.toContain('[M1-');
    expect(material).not.toContain(future);
    expect(hints).not.toContain('[M4-');
  });

  it('includes source marker overhead when splitting batches by input size', () => {
    const chat = [message(false, { mes: Array(35).fill('a').join('\n') }), message(false, {
      mes: Array(35).fill('b').join('\n'),
    })];
    useChat(chat);

    expect(planBatches(chat, [0, 1], 500, 10)).toEqual([[0], [1]]);
  });

  it('includes copied reminder text when splitting batches by input size', () => {
    const body = '能见度不足三十米。'.repeat(8);
    const chat = [message(false, { mes: body }), message(false, { mes: body })];
    useChat(chat);
    expect((`【角色·Character】\n[M1-P1] ${body}`.length) * 2).toBeLessThan(500);

    expect(planBatches(chat, [0, 1], 500, 10)).toEqual([[0], [1]]);
  });

  it('includes preceding user paragraphs and their reminders in batch sizing', () => {
    const userBody = '我已经搬出旧居，生活条件改善了。'.repeat(6);
    const chat = [
      message(true, { mes: userBody }), message(),
      message(true, { mes: userBody }), message(),
    ];
    useChat(chat);

    expect(planBatches(chat, [1, 3], 500, 10)).toEqual([[1], [3]]);
    expect(planBatches(chat, [1, 3], 10000, 10)).toEqual([[1, 3]]);
  });

  it('sends batch instructions separately, retaining floor order and clean stored summaries', async () => {
    const chat = [
      message(true), message(),
      message(true, { mes: 'Continue the story.' }), message(false, { mes: 'The second response.' }),
    ];
    useChat(chat);
    const floors = [1, 2].map(n => ({ ...summary, n, summary: `Verified floor ${n}.`,
      tags: { mentioned: ['访客' + n], concepts: ['凭证' + n], hooks: ['失踪的钥匙' + n] } }));
    vi.mocked(client.requestViaMainApi).mockResolvedValue(
      `<thinking>Per-floor source records.</thinking>{"floors":[]}\n${JSON.stringify({ floors })}\n<thinking>核对 {"floors": []}`,
    );

    expect(await batchBackfill({ floors: [1, 3] })).toMatchObject({ done: 2, total: 2, cancelled: false });

    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages[0]).toEqual({ role: 'system', content: JAILBREAK_PROMPT });
    const tail = messages.slice(-4);
    const thinking = buildBatchThinking(2);
    expect(tail).toEqual([
      { role: 'system', content: expect.stringContaining('长度必须等于 2') },
      { role: 'user', content: expect.stringContaining('The second response.') },
      { role: 'system', content: thinking.checklist },
      { role: 'assistant', content: thinking.prefill },
    ]);
    expect(tail[0].content).not.toContain('The first response.');
    expect(tail[0].content).toContain(RULE_SUMMARY_COMPOSITION);
    expect(tail[0].content).toContain('每个 floors 元素增加 tags');
    for (const [i, floor] of [1, 3].entries()) expect(chat[floor].extra?.bbs_leaf?.tags).toMatchObject(floors[i].tags);
    expect(tail[1].content).not.toContain('【批量任务说明(关键)】');
    expect(tail[1].content).toContain('━━ 第 1 楼 ━━\n【用户·User】\n[M1-P1] Start the story.');
    expect(tail[1].content).toContain('[M2-P1] The first response.');
    expect(tail[1].content).toContain('━━ 第 2 楼 ━━\n【用户·User】\n[M3-P1] Continue the story.');
    expect(tail[1].content).toContain('[M4-P1] The second response.');
    expect(tail[1].content.match(/\[M\d+-P\d+\]/g)).toEqual(['[M1-P1]', '[M2-P1]', '[M3-P1]', '[M4-P1]']);
    expect(tail[1].content.indexOf('The first response.')).toBeLessThan(tail[1].content.indexOf('The second response.'));
    expect([chat[1], chat[3]].map(m => m.extra?.bbs_leaf?.text)).toEqual(floors.map(f => f.summary));
  });

  it('批量只发送一份批前地图，逐楼记录空间变化，不覆盖人物、物品、位置和旧描述', async () => {
    const chat = [message(true), message(), message(true), message()];
    useChat(chat);
    const floors = [
      { ...summary, n: 1, scenes: { add: [
        { path: ['旧馆', '书房'], desc: '保留原文', position: '中央' },
        { path: ['旧馆', '花厅'], desc: '阳光充足' },
      ] } },
      { ...summary, n: 2, location: '错误位置', items: { add: [{ name: '误填' }] }, npcs: { add: [{ name: '误填' }] },
        scenes: { update: [{ path: ['旧馆', '书房'], desc: '不要覆盖', links: [{ to: '花厅', dir: '东', rel: '相邻' }] }],
          reparent: [{ node: ['旧馆'], newPath: ['别处'] }] } },
    ];
    vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify({ floors }));
    expect(await batchBackfill({ floors: [1, 3] })).toMatchObject({ done: 2 });
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages.filter(m => m.content.includes('【已知地点】（批前'))).toHaveLength(1);
    expect(messages.some(m => m.content.includes('【空间关系增量】'))).toBe(true);
    expect(chat[1].extra?.bbs_leaf?.delta?.scenes?.add?.[0].links).toBeUndefined();
    expect(chat[3].extra?.bbs_leaf?.delta?.scenes?.update?.[0].links?.[0].dir).toBe('东');
    expect(memory.scenes.find(s => s.name === '书房')).toMatchObject({
      position: '中央', desc: '保留原文', links: [{ to: '旧馆 › 花厅', rel: '相邻' }],
    });
    expect(memory.items).toEqual([]);
    expect(memory.npcs).toEqual([]);
    expect(memory.state.location).not.toBe('错误位置');
  });

  it('批量摘要仅附一次批前别名对照，排除后续楼层的称呼', async () => {
    const prior = leaf(), future = { ...leaf(), id: 'future' };
    prior.delta = { protagonist: { aliases: ['青'] }, npcs: { add: [{ name: '林秋', aliases: ['秋', '小秋'] }] } };
    future.delta = { npcs: { add: [{ name: '未来人物', aliases: ['未来称呼'] }] } };
    useChat([message(false, { extra: { bbs_leaf: prior } }), message(true), message(), message(true), message(),
      message(false, { extra: { bbs_leaf: future } })]);
    vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify({ floors: [1, 2].map(n => ({ ...summary, n })) }));
    expect(await batchBackfill({ floors: [2, 4] })).toMatchObject({ done: 2 });
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    const [system, input] = messages.slice(-4);
    expect(system.content).toContain('participants 和 mentioned 只填主名');
    expect(input.content).toContain('["User",["青"]]');
    expect(input.content.split('["林秋",["秋","小秋"]]')).toHaveLength(2);
    expect(input.content).not.toContain('未来称呼');
  });

  it('keeps each batch reminder inside its own floor with original message IDs', async () => {
    const bodies = ['风速超过九级，气温降到零下三十三度。', '她已经搬出旧居，生活条件改善了。'];
    const chat = [
      message(true), message(false, { mes: bodies[0] }),
      message(true), message(false, { mes: bodies[1] }),
    ];
    useChat(chat);
    const floors = [1, 2].map(n => ({ ...summary, n, summary: `Verified floor ${n}.` }));
    vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify({ floors }));

    expect(await batchBackfill({ floors: [1, 3] })).toMatchObject({ done: 2 });

    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    const material = vi.mocked(client.requestViaMainApi).mock.calls[0][0].at(-3)!.content;
    const [first, second] = material.split('━━ 第 2 楼 ━━');
    expect(first.split(SOURCE_HINTS_HEADER)).toHaveLength(2);
    expect(second.split(SOURCE_HINTS_HEADER)).toHaveLength(2);
    expect(first.split(SOURCE_HINTS_HEADER)[1]).toContain(`[M2-P1] ${bodies[0]}`);
    expect(first).not.toContain('[M4-P1]');
    expect(second.split(SOURCE_HINTS_HEADER)[1]).toContain(`[M4-P1] ${bodies[1]}`);
    expect(second).not.toContain('[M2-P1]');
    expect([chat[1], chat[3]].map(m => m.mes)).toEqual(bodies);
    expect([chat[1], chat[3]].map(m => m.extra?.bbs_leaf?.text)).toEqual(floors.map(f => f.summary));
  });
});

describe.each(['automatic', 'manual'] as const)('compression JSON output (%s)', mode => {
  const originalPrompts = { ...settings.apiSettings.prompts };
  const original = {
    resummaryJailbreak: settings.apiSettings.resummaryJailbreak,
    leafBatchThreshold: settings.apiSettings.leafBatchThreshold,
    leafKeepRecent: settings.apiSettings.leafKeepRecent,
    resummaryThreshold: settings.apiSettings.resummaryThreshold,
    higherResummaryThreshold: settings.apiSettings.higherResummaryThreshold,
    summaryMaxRetries: settings.apiSettings.summaryMaxRetries,
  };

  beforeEach(() => {
    Object.assign(settings.apiSettings.prompts, { resummary: '', resummary2: '' });
    settings.apiSettings.summarySuccessPreviewEnabled = mode === 'manual';
    Object.assign(settings.apiSettings, {
      leafBatchThreshold: 2,
      leafKeepRecent: 0,
      resummaryThreshold: 2,
      higherResummaryThreshold: 2,
      summaryMaxRetries: 0,
    });
  });

  afterEach(() => {
    Object.assign(settings.apiSettings.prompts, originalPrompts);
    Object.assign(settings.apiSettings, original);
  });

  function seedInputs(level: number, texts?: string[]): string[] {
    const chat = [0, 1].map(index => message(false, {
      extra: { bbs_leaf: { ...leaf(), id: `leaf-${index}`, text: texts?.[index] ?? leaf().text, createdAt: index } },
    }));
    useChat(chat);
    if (level === 0) return ['leaf-0', 'leaf-1'];
    memory.summaries.push(...[0, 1].map(index => ({
      id: `input-${index}`,
      text: texts?.[index] ?? `Earlier summary ${index}.`,
      level,
      createdAt: index,
      auto: true,
      childIds: [`leaf-${index}`],
    })));
    return ['input-0', 'input-1'];
  }

  async function compress(ids: string[]) {
    return mode === 'automatic' ? checkResummary() : (await summarizeSelected(ids)).made;
  }

  it.each([
    { level: 0, enabled: false, custom: '' },
    { level: 1, enabled: false, custom: '自定义破限文本' },
    { level: 2, enabled: true, custom: '自定义破限文本' },
  ])('L1 及以上总结合并遵循破限开关 ($level, $enabled)', async ({ level, enabled, custom }) => {
    settings.apiSettings.resummaryJailbreak = enabled;
    settings.apiSettings.prompts.jailbreak = custom;
    expect(await compress(seedInputs(level))).toBe(1);
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages.slice(0, -3)).toEqual(enabled ? [{ role: 'system', content: custom }] : []);
    const contents = messages.slice(-3).map(m => m.content).join('\n');
    expect(contents).not.toContain(custom || JAILBREAK_PROMPT);
  });

  it.each([0, 1, 2])('ends with user material and accepts legacy replies, storing only final data (input level=%s)', async level => {
    const ids = seedInputs(level);
    const finalSummary = 'The confirmed merged facts.';
    // Keep compatibility with legacy replies that only include a closing tag.
    vi.mocked(client.requestViaMainApi).mockResolvedValue(
      `F1 | source 1 | confirmed fact\nCoverage: F1 | confirmed merged facts\n</thinking>\n{"summary":"初稿"}\n好像超字数了。\n${JSON.stringify({ summary: finalSummary })}`,
    );

    expect(await compress(ids)).toBe(1);
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages[0]).toEqual({ role: 'system', content: JAILBREAK_PROMPT });
    expect(messages.slice(-3)).toEqual([
      { role: 'system', content: expect.stringContaining('{ "summary":') },
      { role: 'system', content: level === 0 ? RESUMMARY_CHECKLIST : expect.stringContaining('【高层总结完成前核查】') },
      expect.objectContaining({ role: 'user' }),
    ]);
    const sourceText = level === 0 ? 'An existing summary.' : 'Earlier summary 0.';
    expect(messages.at(-1)?.content).toContain(sourceText);
    expect(messages.at(-1)?.content).toContain(`[1] ${sourceText}`);
    expect(messages.at(-1)?.content).toContain('[2] ');
    expect(messages.at(-1)?.content).not.toMatch(/\[M\d+-P\d+\]/);
    expect(messages.at(-3)?.content).not.toContain(sourceText);
    expect(messages.at(-3)?.content).toContain(level === 0 ? RULE_SUMMARY_COMPOSITION : '允许整件、整段舍弃');
    expect(messages.at(-1)?.content).not.toContain('【输出要求】');
    expect(messages.at(-1)?.content).not.toContain(SOURCE_HINTS_HEADER);
    expect(messages.map(m => m.content).join('\n')).not.toMatch(/thinking|预填充|prefill|检查记录|简记核查/i);
    const saved = memory.summaries.at(-1);
    expect(saved).toMatchObject({ text: finalSummary, level: level + 1, childIds: ids });
    expect(JSON.stringify(saved)).not.toContain('Coverage:');
  });

  it.each([
    [0, false], [1, false], [2, false], [0, true], [1, true],
  ] as const)('copies numbered sources with time ranges without inflating budgets (input level=%s, custom=%s)', async (level, custom) => {
    const key = level === 0 ? 'resummary' : 'resummary2';
    const template = 'CUSTOM {{content}}\nBUDGET ' + (level ? '{{target_min}}-{{target_max}}' : '{{resummary_words}}');
    if (custom) settings.apiSettings.prompts[key] = template;
    const texts = [
      '本段能见度不足三十米，红外探测距离受限。',
      '她已经搬出旧居，生活条件改善了。',
    ];
    const ids = seedInputs(level, texts);
    const inputs = level === 0
      ? context.getContext()!.chat.map(m => m.extra!.bbs_leaf!)
      : [...memory.summaries];
    for (const input of inputs) {
      input.timeStart = summary.timeStart;
      input.timeEnd = summary.timeEnd;
    }
    const sources = texts.map((text, index) => ({
      source: `[${index + 1}]`,
      text: `(${summary.timeStart} – ${summary.timeEnd}) ${text}`,
    }));
    const content = sources.map(({ source, text }) => `${source} ${text}`).join('\n\n');
    const expected = buildResummaryPrompt({ user: 'User', char: 'Character', content, level: level + 1 });

    expect(await compress(ids)).toBe(1);

    const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
    expect(messages.at(-1)?.role).toBe('user');
    expect(messages.some(m => m.role === 'assistant')).toBe(false);
    expect(messages.map(m => m.content).join('\n')).not.toMatch(/thinking|预填充|prefill|检查记录|简记核查/i);
    expect(messages.at(-3)?.content).toBe(expected.system);
    expect(messages.at(-1)?.content).toBe(expected.user + renderSourceHints(sources));
    expect(messages.at(-1)?.content.split(SOURCE_HINTS_HEADER)).toHaveLength(2);
    expect(messages.at(-1)?.content).not.toMatch(/\[M\d+-P\d+\]/);
    expect(inputs.map(input => input.text)).toEqual(texts);
    expect(memory.summaries.at(-1)?.text).toBe(summary.summary);
    expect(messages.at(-2)?.content).toBe(expected.checklist);
    if (custom) {
      expect(messages.at(-1)?.content).toContain('CUSTOM ');
      expect(settings.apiSettings.prompts[key]).toBe(template);
    }
  });

  it('does not save JSON embedded in an unfinished audit', async () => {
    const ids = seedInputs(0);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('<thinking>{"summary":"unfinished audit"}');

    expect(await compress(ids)).toBe(0);
    expect(memory.summaries).toHaveLength(0);
  });
});


describe('automatic contiguous compression', () => {
  const original = {
    leafBatchThreshold: settings.apiSettings.leafBatchThreshold,
    leafKeepRecent: settings.apiSettings.leafKeepRecent,
    resummaryThreshold: settings.apiSettings.resummaryThreshold,
    higherResummaryThreshold: settings.apiSettings.higherResummaryThreshold,
    summaryMaxRetries: settings.apiSettings.summaryMaxRetries,
  };

  beforeEach(() => {
    Object.assign(settings.apiSettings, {
      leafBatchThreshold: 8, leafKeepRecent: 0, resummaryThreshold: 5,
      higherResummaryThreshold: 3, summaryMaxRetries: 0, summarySuccessPreviewEnabled: false,
    });
  });
  afterEach(() => Object.assign(settings.apiSettings, original));

  const range = (start: number, count: number) => Array.from({ length: count }, (_, i) => start + i);
  const leafId = (floor: number) => `contiguous-leaf-${floor}`;
  const withLeaf = (floor: number) => message(false, {
    extra: { bbs_leaf: { ...leaf(), id: leafId(floor), text: `Summary at floor ${floor}.`, createdAt: floor } },
  });

  function seedLeaves(floors: number[]) {
    const chat = Array.from({ length: Math.max(...floors) + 1 }, () => message());
    for (const floor of floors) chat[floor] = withLeaf(floor);
    useChat(chat);
    return chat;
  }

  function group(id: string, level: number, floors: number[], createdAt = floors[0]) {
    memory.summaries.push({
      id, level, text: `Existing ${id}.`, auto: true, createdAt, childIds: floors.map(leafId),
    });
    return id;
  }

  it('does not combine isolated floors #403, #417, #567 and #576 to meet a threshold', async () => {
    settings.apiSettings.leafBatchThreshold = 4;
    const floors = [403, 417, 567, 576], chat = seedLeaves(floors);
    expect(await checkResummary()).toBe(0);
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(memory.summaries).toHaveLength(0);
    expect(floors.map(floor => chat[floor].extra?.bbs_leaf?.id)).toEqual(floors.map(leafId));
  });

  it('preserves an early isolated L0 and compresses the later run of eight', async () => {
    seedLeaves(range(0, 17));
    group('middle-L1', 1, range(1, 8));
    expect(await checkResummary()).toBe(1);
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    expect(memory.summaries.at(-1)).toMatchObject({ level: 1, childIds: range(9, 8).map(leafId) });
    expect(memory.summaries.flatMap(node => node.childIds)).not.toContain(leafId(0));
  });

  it('does not combine five L1 nodes across a retained L0', async () => {
    seedLeaves(range(0, 11));
    [[0, 1], [2, 3], [5, 6], [7, 8], [9, 10]].forEach((floors, i) => group(`L1-${i}`, 1, floors));
    expect(await checkResummary()).toBe(0);
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(memory.summaries).toHaveLength(5);
    expect(memory.summaries.flatMap(node => node.childIds)).not.toContain(leafId(4));
  });

  it.each([2, 3])('L%s cannot cross a lower-level break but can compress a later complete run', async level => {
    seedLeaves(range(0, 9));
    group('isolated', level, [0, 1]);
    group('later-a', level, [3, 4]);
    group('later-b', level, [5, 6]);
    expect(await checkResummary()).toBe(0);
    expect(client.requestViaMainApi).not.toHaveBeenCalled();

    group('later-c', level, [7, 8]);
    expect(await checkResummary()).toBe(1);
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    expect(memory.summaries.at(-1)).toMatchObject({
      level: level + 1, childIds: ['later-a', 'later-b', 'later-c'],
    });
    expect(memory.summaries.flatMap(node => node.childIds)).not.toContain('isolated');
    expect(memory.summaries.flatMap(node => node.childIds)).not.toContain(leafId(2));
  });

  it('combines five contiguous L1 nodes in floor order even when created in reverse order', async () => {
    seedLeaves(range(0, 10));
    for (const i of [4, 3, 2, 1, 0]) group(`L1-${i}`, 1, [i * 2, i * 2 + 1], 100 - i);
    expect(await checkResummary()).toBe(1);
    expect(memory.summaries.at(-1)).toMatchObject({
      level: 2, childIds: range(0, 5).map(i => `L1-${i}`),
    });
    const sent = vi.mocked(client.requestViaMainApi).mock.calls[0][0].map(msg => msg.content).join('\n');
    expect(sent.indexOf('Existing L1-0.')).toBeLessThan(sent.indexOf('Existing L1-4.'));
  });

  it('excludes the most recent L0 roots before finding a complete run', async () => {
    settings.apiSettings.leafKeepRecent = 3;
    const chat = seedLeaves(range(0, 13));
    group('middle-L1', 1, [1, 2]);
    // Eleven L0 roots exist, but after retaining the newest three the run has only seven.
    expect(await checkResummary()).toBe(0);
    expect(client.requestViaMainApi).not.toHaveBeenCalled();

    chat.push(withLeaf(13));
    expect(await checkResummary()).toBe(1);
    expect(memory.summaries.at(-1)).toMatchObject({ level: 1, childIds: range(3, 8).map(leafId) });
    const collected = new Set(memory.summaries.flatMap(node => node.childIds));
    for (const floor of [0, 11, 12, 13]) expect(collected.has(leafId(floor))).toBe(false);
  });

  it.each(['missing', 'swipe'] as const)('treats an AI floor with a %s summary as a break', async kind => {
    settings.apiSettings.leafBatchThreshold = 4;
    const chat = seedLeaves(range(0, 5));
    if (kind === 'missing') delete chat[2].extra!.bbs_leaf;
    else chat[2].swipe_id = 1;
    expect(await checkResummary()).toBe(0);
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(memory.summaries).toHaveLength(0);
  });

  it('allows normal user, system and omitted-message gaps between consecutive AI summaries', async () => {
    settings.apiSettings.leafBatchThreshold = 4;
    const floors = [0, 2, 4, 6], chat = seedLeaves(floors);
    chat[1] = message(true);
    chat[3] = message(false, { is_system: true, extra: { type: 'narrator' } });
    chat[5] = message(false, { extra: { bbs_omit: true } });
    expect(await checkResummary()).toBe(1);
    expect(memory.summaries.at(-1)).toMatchObject({ level: 1, childIds: floors.map(leafId) });
  });

  it('keeps existing manual mixed-level merging independent of automatic thresholds and retention', async () => {
    settings.apiSettings.leafKeepRecent = 100;
    seedLeaves(range(0, 5));
    group('manual-L1', 1, [0, 1]);
    expect(await summarizeSelected([leafId(2), 'manual-L1'])).toMatchObject({ made: 1 });
    expect(memory.summaries.at(-1)).toMatchObject({
      level: 2, auto: false, childIds: ['manual-L1', leafId(2)],
    });
  });

  it('uses the newly created L1 when the same call cascades into a contiguous L2', async () => {
    seedLeaves(range(0, 16));
    const previous = range(0, 4).map(i => group(`previous-${i}`, 1, [i * 2, i * 2 + 1]));
    expect(await checkResummary()).toBe(2);
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(2);
    expect(memory.summaries).toHaveLength(6);
    const [newL1, newL2] = memory.summaries.slice(-2);
    expect(newL1).toMatchObject({ level: 1, childIds: range(8, 8).map(leafId) });
    expect(newL2).toMatchObject({ level: 2, childIds: [...previous, newL1.id] });
  });

  it.each(['automatic', 'manual'] as const)('%s L0 直接写入；L1、L2、L3 各自等确认，后续层使用人工修订稿', async mode => {
    Object.assign(settings.apiSettings, { summarySuccessPreviewEnabled: true, leafBatchThreshold: 2,
      resummaryThreshold: 2, higherResummaryThreshold: 2 });
    const chat = seedLeaves(range(0, 7));
    chat.push(message(), message(true));
    group('a', 1, [0, 1]); group('b', 1, [2, 3]); group('c', 1, [4, 5]);
    memory.summaries.push({ id: 'ab', level: 2, text: '早期总结', auto: true, createdAt: 0, childIds: ['a', 'b'] });
    if (mode === 'manual') await prepareSummaryFloor(7);
    else await maybeSummarizePrevAi(false);
    expect(chat[7].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(summaryResponses.find(record => record.title === '单楼摘要 #7')).toMatchObject({
      applied: true, attempts: [{ kind: 'ok' }],
    });
    expect(memory.summaries).toHaveLength(4);
    const evidence = vi.spyOn(bridge, 'captureSummaryEvidence');
    for (const level of [1, 2, 3]) {
      const draft = summaryResponses[0];
      expect(draft).toMatchObject({ title: `自动 L${level} 总结`, applied: false });
      expect(summaryResponseUi.selectedId).toBe(draft.id);
      expect(engineState.running).toBe(false);
      expect(currentSummaryPromise()).toBeNull();
      summaryResponseUi.selectedId = 0;
      evidence.mockClear();
      expect(await checkResummary()).toBe('pending');
      expect(evidence).not.toHaveBeenCalled();
      expect(summaryResponseUi.selectedId).toBe(0);
      expect(await resummarizeNow()).toBe('pending');
      expect(summaryResponseUi.selectedId).toBe(draft.id);
      expect(client.requestViaMainApi).toHaveBeenCalledTimes(level + 1);
      await recoverSummaryResponse(draft, JSON.stringify({ summary: `人工确认第${level}层` }));
      expect(memory.summaries.at(-1)).toMatchObject({ level, text: `人工确认第${level}层` });
      if (level < 3) {
        await vi.waitFor(() => expect(summaryResponses[0]).toMatchObject({
          title: `自动 L${level + 1} 总结`, attempts: [{ kind: 'ready' }],
        }));
        const nextMessages = vi.mocked(client.requestViaMainApi).mock.calls.at(-1)![0];
        expect(nextMessages.find(m => m.role === 'user')?.content).toContain(`人工确认第${level}层`);
      }
    }
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(4);
  });

  it('L2 正在生成时仍可继续聊天并写 L0，同批高层只请求一次', async () => {
    Object.assign(settings.apiSettings, { summarySuccessPreviewEnabled: true, leafBatchThreshold: 2, resummaryThreshold: 2 });
    const chat = seedLeaves(range(0, 4));
    group('existing', 1, [0, 1]);
    await checkResummary();
    let finish!: (raw: string) => void;
    vi.mocked(client.requestViaMainApi).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await recoverSummaryResponse(summaryResponses[0], '{"summary":"第一层"}');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(engineState.running).toBe(false);
    chat.push(message(true), message(), message(true));
    await maybeSummarizePrevAi(false);
    expect(chat[5].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(currentAutoSummaryPromise()).toBeNull();
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(3);
    finish('{"summary":"第二层待确认"}');
    await vi.waitFor(() => expect(summaryResponses.find(r => r.title === '自动 L2 总结')?.attempts[0].kind).toBe('ready'));
    expect(memory.summaries.every(node => node.level === 1)).toBe(true);
  });

  it('自动总结失败保留原文；失效草稿不会写入或阻止为新来源生成', async () => {
    settings.apiSettings.summarySuccessPreviewEnabled = true;
    const chat = seedLeaves(range(0, 8));
    vi.mocked(client.requestViaMainApi).mockResolvedValueOnce('invalid');
    expect(await checkResummary()).toBe(0);
    expect(summaryResponseUi.selectedId).toBe(0);
    expect(summaryResponses[0].attempts[0].raw).toBe('invalid');
    await checkResummary();
    const draft = summaryResponses[0];
    chat[0].extra!.bbs_leaf!.text += ' 已修改';
    await expect(recoverSummaryResponse(draft, '{"summary":"旧草稿"}')).rejects.toThrow('已改变');
    expect(memory.summaries).toHaveLength(0);
    expect(await checkResummary()).toBe('pending');
    expect(summaryResponses[0].id).not.toBe(draft.id);
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(3);
  });
});

describe('批量补摘转逐楼', () => {
  const { summaryMaxRetries, batchMaxFloors, leafBatchThreshold, leafKeepRecent } = settings.apiSettings;
  beforeEach(() => Object.assign(settings.apiSettings, {
    summaryMaxRetries: 1, batchMaxFloors: 3, leafBatchThreshold: 2, leafKeepRecent: 0,
  }));
  afterEach(() => Object.assign(settings.apiSettings, { summaryMaxRetries, batchMaxFloors, leafBatchThreshold, leafKeepRecent }));

  it('某楼两次失败停在原楼，保留前批和本批进度，下次从缺口继续', async () => {
    const chat = Array.from({ length: 7 }, () => message());
    useChat(chat);
    const requests: Array<[string, number]> = [];
    const batchOfThree = JSON.stringify({ floors: [summary, summary, summary] });
    const send = vi.mocked(client.requestViaMainApi).mockImplementation(async () => {
      const title = summaryResponses[0].title;
      requests.push([title, batchState.done]);
      if (title === '批量摘要 #0、#1、#2') return batchOfThree;
      if (title === '单楼摘要 #3' && summaryResponses[0].attempts.length === 2) return JSON.stringify(summary);
      return 'broken';
    });
    expect(await batchBackfill()).toEqual({ done: 4, total: 7, cancelled: false });
    expect(requests).toEqual([
      ['批量摘要 #0、#1、#2', 0], ['批量摘要 #3、#4、#5', 3], ['批量摘要 #3、#4、#5', 3],
      ['单楼摘要 #3', 3], ['单楼摘要 #3', 3], ['单楼摘要 #4', 4], ['单楼摘要 #4', 4],
    ]);
    expect(chat.map(m => !!m.extra?.bbs_leaf)).toEqual([true, true, true, true, false, false, false]);
    expect(engineState.lastError).toMatch(/停在 #4.*摘要失败/);
    expect(batchState).toMatchObject({ running: false, done: 4, total: 7 });

    settings.apiSettings.leafBatchThreshold = 0;
    send.mockClear().mockResolvedValue(batchOfThree);
    expect(await batchBackfill()).toEqual({ done: 3, total: 3, cancelled: false });
    expect(send).toHaveBeenCalledOnce();
    expect(summaryResponses[0].title).toBe('批量摘要 #4、#5、#6');
  });

  it.each(['broken', JSON.stringify(summary)])('逐楼请求期间取消，当前主 API 返回后不再重试、跳楼或合并 (%s)', async raw => {
    const chat = Array.from({ length: 3 }, () => message());
    useChat(chat);
    let finish!: (raw: string) => void;
    const send = vi.mocked(client.requestViaMainApi)
      .mockResolvedValueOnce('broken').mockResolvedValueOnce('broken')
      .mockResolvedValueOnce(JSON.stringify(summary))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const run = batchBackfill();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(4));
    expect(batchState).toMatchObject({ running: true, done: 1, total: 3 });
    cancelBatchBackfill();
    expect(send.mock.calls[3][1]?.signal?.aborted).toBe(true);
    finish(raw);
    const done = raw === 'broken' ? 1 : 2;
    expect(await run).toEqual({ done, total: 3, cancelled: true });
    expect(batchState).toMatchObject({ running: false, cancelRequested: false, done });
    expect(chat.filter(m => m.extra?.bbs_leaf)).toHaveLength(done);
    expect(chat[2].extra?.bbs_leaf).toBeUndefined();
    expect(engineState.lastError).toBe('');
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('取消整批请求时中止副 API，无重试、无逐楼回退', async () => {
    useChat([message(), message()]);
    vi.mocked(settings.getChannelForTask).mockReturnValue(settings.newChannel());
    const send = vi.spyOn(client, 'requestCompletion').mockImplementation((_channel, _messages, options) =>
      new Promise((_resolve, reject) => options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason), { once: true })));
    const run = batchBackfill();
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    cancelBatchBackfill();
    expect(await run).toEqual({ done: 0, total: 2, cancelled: true });
    expect(send).toHaveBeenCalledOnce();
    expect(summaryResponses).toHaveLength(1);
    expect(summaryResponses[0].attempts).toHaveLength(1);
    expect(engineState.lastError).toBe('');
  });
});

describe('返回复用通过真实摘要写入路径', () => {
  it('失败返回修好后复用，关窗草稿保留且不新增 API 请求', async () => {
    const chat = [message(true), message()]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken JSON');
    await summarizeFloor(1);
    const record = summaryResponses[0];
    expect(chat[1].extra?.bbs_leaf).toBeUndefined();
    record.attempts[0].draft = JSON.stringify(summary);
    const calls = vi.mocked(client.requestViaMainApi).mock.calls.length;
    await recoverSummaryResponse(record, record.attempts[0].draft);
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(calls);
    expect(record.applied).toBe(true);
    await expect(recoverSummaryResponse(record, JSON.stringify(summary))).rejects.toThrow('不能重复');
  });
  it.each(['swipe', 'body', 'leaf', 'chat'] as const)('%s 改变后拒绝修复旧返回', async change => {
    const chat = [message(true), message()]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
    await summarizeFloor(1);
    const record = summaryResponses[0];
    if (change === 'swipe') chat[1].swipe_id = 1;
    if (change === 'body') chat[1].mes = 'Edited source';
    if (change === 'leaf') chat[1].extra = { bbs_leaf: leaf() };
    if (change === 'chat') useChat([message(true), message()]);
    await expect(recoverSummaryResponse(record, JSON.stringify(summary))).rejects.toThrow('已改变');
    expect(record.applied).toBe(false);
    expect(chat[1].extra?.bbs_leaf?.text).not.toBe(summary.summary);
  });
  it('切换聊天后返回原聊天也不能接收替换过的聊天数组', async () => {
    const chat = [message(true), message()]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockImplementation(async () => {
      useChat([message(true), message()]);
      return JSON.stringify(summary);
    });
    await summarizeFloor(1);
    expect(chat[1].extra?.bbs_leaf).toBeUndefined();
    expect(summaryResponses[0].attempts[0].raw).toBe(JSON.stringify(summary));
    expect(engineState.lastError).toContain('已改变');
  });
  it('重摘失败不改旧摘要；修复后保留 ID 并显式替换', async () => {
    const old = leaf(), chat = [message(false, { extra: { bbs_leaf: old } })]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
    await regenerateFloor(0);
    expect(chat[0].extra?.bbs_leaf).toBe(old);
    await recoverSummaryResponse(summaryResponses[0], JSON.stringify(summary));
    expect(chat[0].extra?.bbs_leaf).toMatchObject({ id: old.id, text: summary.summary });
  });
  it('失败合并的子节点已被另一合并收纳时，不能复用建立第二个父节点', async () => {
    const first = leaf(), second = { ...leaf(), id: 'second-page', text: '第二条' };
    const chat = [message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
    await summarizeSelected([first.id, second.id]);
    const record = summaryResponses[0];
    vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify(summary));
    expect((await summarizeSelected([first.id, second.id])).made).toBe(1);
    await expect(recoverSummaryResponse(record, JSON.stringify(summary))).rejects.toThrow('已改变');
    expect(memory.summaries).toHaveLength(1);
  });
  it('后面独立楼层成功后，前面失败返回仍能编辑复用', async () => {
    const chat = [message(true), message(), message(true), message()]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
    await summarizeFloor(1);
    const first = summaryResponses[0];
    vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify({ summary: '后楼成功' }));
    await summarizeFloor(3);
    const later = chat[3].extra?.bbs_leaf;
    await recoverSummaryResponse(first, JSON.stringify(summary));
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(chat[3].extra?.bbs_leaf).toBe(later);
  });
  it.each(['single', 'batch'] as const)('%s 在异步证据捕获时源文变化，不发送旧材料', async mode => {
    const chat = [message(true), message()]; useChat(chat);
    vi.spyOn(bridge, 'captureSummaryEvidence').mockImplementation(async () => {
      chat[1].mes += ' source changed';
      return null;
    });
    if (mode === 'single') await summarizeFloor(1); else await batchBackfill();
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(chat[1].extra?.bbs_leaf).toBeUndefined();
    expect(engineState.lastError).toContain('已改变');
  });
  it('整批及逐楼全部失败后可以复用整批返回；不会调用 API', async () => {
    const chat = [message(true), message(), message(true), message()]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
    await batchBackfill();
    const record = summaryResponses.find(r => r.title.startsWith('批量'))!;
    const calls = vi.mocked(client.requestViaMainApi).mock.calls.length;
    await recoverSummaryResponse(record, JSON.stringify({ floors: [summary, { summary: '第二楼' }] }));
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(chat[3].extra?.bbs_leaf?.text).toBe('第二楼');
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(calls);
  });
  it('整批失败但逐楼回退成功后，旧整批返回不可覆盖新摘要', async () => {
    const chat = [message(true), message()]; useChat(chat);
    let count = 0;
    vi.mocked(client.requestViaMainApi).mockImplementation(async () =>
      ++count <= settings.apiSettings.summaryMaxRetries + 1 ? 'broken' : JSON.stringify(summary));
    await batchBackfill();
    const record = summaryResponses.find(r => r.title.startsWith('批量'))!;
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
    await expect(recoverSummaryResponse(record, JSON.stringify({ floors: [{ summary: '旧返回' }] }))).rejects.toThrow('已改变');
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
  });
});


describe.each([false, true])('手动 L0 直接保存（成功预览=%s）', previewEnabled => {
  beforeEach(() => { settings.apiSettings.summarySuccessPreviewEnabled = previewEnabled; });

  it('单楼成功直接写入、释放 busy/currentRun，不弹窗且只准备和请求一次', async () => {
    const chat = [message(true), message()]; useChat(chat);
    const prepareTables = vi.spyOn(summaryTables, 'prepareSummaryTables');
    await prepareSummaryFloor(1);
    const record = summaryResponses[0];
    expect(record.attempts.at(-1)?.kind).toBe('ok');
    expect(record.applied).toBe(true);
    expect(summaryResponseUi.selectedId).toBe(0);
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(engineState.running).toBe(false);
    expect(currentSummaryPromise()).toBeNull();
    expect(prepareTables).toHaveBeenCalledOnce();
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
  });

  it('同页重摘保留手动地图操作顺序，不复用模型生成的地点或把失效手稿发给模型', async () => {
    const old = leaf(), other = { ...leaf(), id: 'other-page' };
    other.delta.scenes = { add: [{ path: ['城', '别墅', '卧室'], desc: '朝南' }] };
    old.delta.scenes = { add: [{ path: ['临时住所'], desc: '旧摘要建立' }], ops: [
      { op: 'update', path: ['城', '别墅'], overview: { enabled: true, text: '用户原稿' } },
      { op: 'reparent', node: ['城', '别墅'], newPath: ['城', '公馆'] },
      { op: 'update', path: ['临时住所'], overview: { enabled: true, text: '可取回' } },
    ] };
    const chat = [message(false, { extra: { bbs_leaf: other } }), message(true), message(false, { extra: { bbs_leaf: old } })];
    useChat(chat);
    expect(await regenerateFloor(2)).toBe(true);
    const saved = chat[2].extra!.bbs_leaf!.delta.scenes!;
    expect(saved.ops).toEqual(old.delta.scenes.ops);
    expect(saved.ops).not.toBe(old.delta.scenes.ops);
    expect(saved.add).toBeUndefined();
    expect(memory.scenes.find(s => s.name === '公馆')?.overview?.text).toBe('用户原稿');
    expect(memory.sceneDrafts).toEqual([{ path: ['临时住所'], text: '可取回' }]);
  });

  it('重摘直接替换且保留原 ID，已有足够 L0 也不额外触发总结', async () => {
    const old = leaf(), other = { ...leaf(), id: 'other-page' };
    const chat = [message(false, { extra: { bbs_leaf: other } }), message(true), message(false, { extra: { bbs_leaf: old } })];
    useChat(chat);
    const saved = { leafBatchThreshold: settings.apiSettings.leafBatchThreshold, leafKeepRecent: settings.apiSettings.leafKeepRecent };
    Object.assign(settings.apiSettings, { leafBatchThreshold: 2, leafKeepRecent: 0 });
    try {
      expect(await regenerateFloor(2)).toBe(true);
      expect(chat[2].extra?.bbs_leaf).toMatchObject({ id: old.id, text: summary.summary });
      expect(chat[2].extra?.bbs_leaf).not.toBe(old);
      expect(summaryResponses[0]).toMatchObject({ applied: true, attempts: [{ kind: 'ok' }] });
      expect(summaryResponseUi.selectedId).toBe(0);
      expect(memory.summaries).toHaveLength(0);
      expect(engineState.running).toBe(false);
      expect(currentSummaryPromise()).toBeNull();
      expect(client.requestViaMainApi).toHaveBeenCalledOnce();
    } finally { Object.assign(settings.apiSettings, saved); }
  });
});

it('手动合并先预览，取消无父节点；确认编辑结果才建父节点', async () => {
  const first = leaf(), second = { ...leaf(), id: 'second-page' };
  const chat = [message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })]; useChat(chat);
  expect(await prepareSelected([first.id, second.id])).toEqual({ made: 0, pending: true });
  expect(memory.summaries).toHaveLength(0);
  expect(engineState.running).toBe(false);
  expect(currentSummaryPromise()).toBeNull();
  const record = summaryResponses[0];
  expect(record).toMatchObject({ applied: false, attempts: [{ kind: 'ready' }] });
  expect(summaryResponseUi.selectedId).toBe(record.id);
  summaryResponseUi.selectedId = 0;
  expect(memory.summaries).toHaveLength(0);
  await expect(recoverSummaryResponse(record, '{"summary":"旧稿"}\n{"summary":null}')).rejects.toThrow('summary');
  expect(memory.summaries).toHaveLength(0);
  await recoverSummaryResponse(record, '{"summary":"人工合并内容"}');
  expect(memory.summaries).toHaveLength(1);
  expect(memory.summaries[0].text).toBe('人工合并内容');
  expect(client.requestViaMainApi).toHaveBeenCalledOnce();
});

it('手动总结预览期间来源变更，确认拒绝迟到写入', async () => {
  const first = leaf(), second = { ...leaf(), id: 'second-page' };
  const chat = [message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })];
  useChat(chat);
  expect(await prepareSelected([first.id, second.id])).toEqual({ made: 0, pending: true });
  const record = summaryResponses[0];
  chat[2].swipe_id = 1;
  await expect(recoverSummaryResponse(record, JSON.stringify(summary))).rejects.toThrow('已改变');
  expect(memory.summaries).toHaveLength(0);
  expect(record.applied).toBe(false);
});

it('自动及批量成功直接应用，不占用手动预览入口', async () => {
  const chat = [message(true), message()]; useChat(chat);
  vi.mocked(client.requestViaMainApi).mockResolvedValue(JSON.stringify({ floors: [summary] }));
  await batchBackfill();
  expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
  expect(summaryResponseUi.selectedId).toBe(0);
  expect(summaryResponses[0].applied).toBe(true);
});
it('手动检测总结先准备一条预览，不在确认前连锁创建高层', async () => {
  const saved = { leafBatchThreshold: settings.apiSettings.leafBatchThreshold, leafKeepRecent: settings.apiSettings.leafKeepRecent };
  Object.assign(settings.apiSettings, { leafBatchThreshold: 2, leafKeepRecent: 0 });
  try {
    const first = leaf(), second = { ...leaf(), id: 'second-page' };
    useChat([message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })]);
    expect(await resummarizeNow()).toBe('pending');
    expect(memory.summaries).toHaveLength(0);
    expect(engineState.running).toBe(false);
    await recoverSummaryResponse(summaryResponses[0], JSON.stringify(summary));
    expect(memory.summaries).toHaveLength(1);
    expect(client.requestViaMainApi).toHaveBeenCalledOnce();
  } finally { Object.assign(settings.apiSettings, saved); }
});
it('带表格的失败返回在后楼已有摘要时拒绝历史楼改当前表', async () => {
  const chat = [message(true), message()]; useChat(chat);
  vi.spyOn(summaryTables, 'prepareSummaryTables').mockResolvedValue({ inputs: [], branch: 'test', system: '', user: '' });
  vi.spyOn(summaryTables, 'parseSummaryTableResult').mockReturnValue(null);
  vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
  await prepareSummaryFloor(1);
  const record = summaryResponses[0];
  chat.push(message(true), message(false, { extra: { bbs_leaf: leaf() } }));
  await expect(recoverSummaryResponse(record, JSON.stringify(summary))).rejects.toThrow('最新楼层');
  expect(chat[1].extra?.bbs_leaf).toBeUndefined();
});


describe('成功预览开关关闭', () => {
  beforeEach(() => { settings.apiSettings.summarySuccessPreviewEnabled = false; });
  it('手动合并成功返回 made=1，手动检测也直接保存', async () => {
    const first = leaf(), second = { ...leaf(), id: 'second-page' };
    useChat([message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })]);
    expect(await prepareSelected([first.id, second.id])).toEqual({ made: 1 });
    expect(memory.summaries).toHaveLength(1);
    expect(summaryResponseUi.selectedId).toBe(0);
    const saved = { leafBatchThreshold: settings.apiSettings.leafBatchThreshold, leafKeepRecent: settings.apiSettings.leafKeepRecent };
    Object.assign(settings.apiSettings, { leafBatchThreshold: 2, leafKeepRecent: 0 });
    memory.summaries.splice(0);
    try {
      expect(await resummarizeNow()).toBe(1);
      expect(memory.summaries).toHaveLength(1);
      expect(summaryResponseUi.selectedId).toBe(0);
    } finally { Object.assign(settings.apiSettings, saved); }
  });
  it('失败仍打开原文、保留编辑复用，不被成功开关禁用', async () => {
    const chat = [message(true), message()]; useChat(chat);
    vi.mocked(client.requestViaMainApi).mockResolvedValue('broken');
    await prepareSummaryFloor(1);
    const record = summaryResponses[0];
    expect(summaryResponseUi.selectedId).toBe(record.id);
    expect(record.attempts[0].raw).toBe('broken');
    const calls = vi.mocked(client.requestViaMainApi).mock.calls.length;
    await recoverSummaryResponse(record, JSON.stringify(summary));
    expect(client.requestViaMainApi).toHaveBeenCalledTimes(calls);
    expect(chat[1].extra?.bbs_leaf?.text).toBe(summary.summary);
  });
  it('请求开始后切换开关不改变该请求模式，关闭开关不自动保存旧待确认草稿', async () => {
    const first = leaf(), second = { ...leaf(), id: 'second-page' };
    useChat([message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })]);
    settings.apiSettings.summarySuccessPreviewEnabled = true;
    vi.mocked(client.requestViaMainApi).mockImplementation(async () => {
      settings.apiSettings.summarySuccessPreviewEnabled = false;
      return JSON.stringify(summary);
    });
    expect(await prepareSelected([first.id, second.id])).toEqual({ made: 0, pending: true });
    const record = summaryResponses[0];
    expect(record.attempts.at(-1)?.kind).toBe('ready');
    expect(memory.summaries).toHaveLength(0);
    expect(engineState.running).toBe(false);
    await recoverSummaryResponse(record, JSON.stringify(summary));
    expect(memory.summaries).toHaveLength(1);
    expect(memory.summaries[0].text).toBe(summary.summary);
  });
});

it('request and response guards retain long old source strings without repeated whole-prefix JSON copies', async () => {
  const marker = 'old-long-source-marker-';
  const chat = [message(true), message(false, { mes: marker + '合成旧正文'.repeat(100_000), extra: { bbs_leaf: leaf() } }),
    message(true), message()];
  useChat(chat);
  let copies = 0;
  const stringify = JSON.stringify;
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((...args: any[]) => {
    const output = (stringify as any)(...args);
    if (output?.length > 100_000 && output.includes(marker)) copies++;
    return output;
  }) as typeof JSON.stringify);
  try {
    await summarizeFloor(3);
    expect(chat[3].extra?.bbs_leaf?.text).toBe(summary.summary);
    expect(copies).toBe(0);
  } finally { spy.mockRestore(); }
});

describe('逐层修订的 AI 草稿', () => {
  function setupHigher() {
    const first = leaf(), second = { ...leaf(), id: 'second-page', text: '第二楼摘要' };
    useChat([message(false, { extra: { bbs_leaf: first } }), message(true), message(false, { extra: { bbs_leaf: second } })]);
    memory.summaries.push(
      { id: 'first-L1', text: '第一段已修订总结', level: 1, createdAt: 3, auto: false, childIds: [first.id] },
      { id: 'second-L1', text: '第二段已确认总结', level: 1, createdAt: 4, auto: false, childIds: [second.id] },
      { id: 'target-L2', text: '待审核的原 L2 总结', level: 2, createdAt: 5, auto: true, childIds: ['first-L1', 'second-L1'] },
      { id: 'unrelated-L1', text: '不相关总结', level: 1, createdAt: 6, auto: true, childIds: ['unrelated-leaf'] },
    );
    return memory.summaries.find(s => s.id === 'target-L2')!;
  }
  it.each([false, true])('修订总结采用当前破限设置（%s）', async enabled => {
    const target = setupHigher();
    const original = settings.apiSettings.resummaryJailbreak;
    settings.apiSettings.resummaryJailbreak = enabled;
    try {
      await draftHigherCorrection(target.id, () => true);
      const messages = vi.mocked(client.requestViaMainApi).mock.calls[0][0];
      expect(messages.slice(0, -3)).toEqual(enabled ? [{ role: 'system', content: JAILBREAK_PROMPT }] : []);
      expect(messages.slice(-3).map(m => m.role)).toEqual(['system', 'system', 'user']);
      expect(messages.map(m => m.content).join('\n')).not.toMatch(/thinking|预填充|prefill|检查记录/i);
    } finally {
      settings.apiSettings.resummaryJailbreak = original;
    }
  });
  it('仅用本条下级生成可编辑草稿，不保存正文、确认上层或重复归档', async () => {
    const target = setupHigher(), original = JSON.stringify(memory.summaries);
    const synchronize = vi.spyOn(bridge, 'syncDaily');
    const keep = vi.spyOn(bridge, 'keepHigherMergeSources');
    const result = await draftHigherCorrection(target.id, () => true);
    expect(result.text).toBe(summary.summary);
    expect(JSON.stringify(memory.summaries)).toBe(original);
    expect(settings.getChannelForTask).toHaveBeenCalledWith('resummary');
    const request = JSON.stringify(vi.mocked(client.requestViaMainApi).mock.calls[0]);
    expect(request).toContain('第一段已修订总结');
    expect(request).toContain('第二段已确认总结');
    expect(request).not.toContain('不相关总结');
    expect(request).not.toContain('待审核的原 L2 总结');
    expect(keep).not.toHaveBeenCalled();
    expect(synchronize).not.toHaveBeenCalled();
    expect(engineState.running).toBe(false);
  });
  it.each(['source', 'guard', 'chat'] as const)('生成期间%s改变后拒绝草稿，保留原总结', async change => {
    const target = setupHigher(); let current = true;
    vi.mocked(client.requestViaMainApi).mockImplementation(async () => {
      if (change === 'source') memory.summaries[0].text = '模型请求期间已重写';
      if (change === 'guard') current = false;
      if (change === 'chat') useChat([message()]);
      return JSON.stringify(summary);
    });
    await expect(draftHigherCorrection(target.id, () => current)).rejects.toThrow('已改变');
    expect(target.text).toBe('待审核的原 L2 总结');
    expect(engineState.running).toBe(false);
  });
  it('高层草稿的反复核对不读取未发送的历史正文', async () => {
    const target = setupHigher(), chat = context.getContext()!.chat;
    const body = vi.fn(() => '不会发送给高层总结模型的长正文'.repeat(100_000));
    Object.defineProperty(chat[1], 'mes', { configurable: true, get: body });
    await draftHigherCorrection(target.id, () => true);
    expect(body).not.toHaveBeenCalled();
    expect(target.text).toBe('待审核的原 L2 总结');
  });
  it('下级仍待审核时不调用模型，也不自动确认来源', async () => {
    const target = setupHigher();
    vi.spyOn(bridge, 'captureSummaryEvidence').mockResolvedValue({ allowedDependencies: ['second-L1'] } as any);
    const keep = vi.spyOn(bridge, 'keepHigherMergeSources');
    await expect(draftHigherCorrection(target.id, () => true)).rejects.toThrow('来源在请求前已失效或未归档');
    expect(client.requestViaMainApi).not.toHaveBeenCalled();
    expect(keep).not.toHaveBeenCalled();
    expect(engineState.running).toBe(false);
  });
  it('无效返回释放运行状态，重试仍只返回草稿', async () => {
    const target = setupHigher();
    vi.mocked(client.requestViaMainApi).mockResolvedValueOnce('{"summary":""}');
    await expect(draftHigherCorrection(target.id, () => true)).rejects.toThrow('原总结已保留');
    expect(engineState.running).toBe(false);
    expect((await draftHigherCorrection(target.id, () => true)).text).toBe(summary.summary);
    expect(target.text).toBe('待审核的原 L2 总结');
  });
  it('本楼 AI 摘要也先返回草稿，来源变化时不应用旧返回', async () => {
    const first = leaf(); useChat([message(false, { extra: { bbs_leaf: first } })]);
    const result = await draftFloorCorrection(0, () => true);
    expect(result.text).toBe(summary.summary);
    expect(first.text).toBe('An existing summary.');
    expect(typeof result.recordSources).toBe('function');
    vi.mocked(client.requestViaMainApi).mockImplementation(async () => {
      context.getContext()!.chat[0].mes = '请求期间修改正文';
      return JSON.stringify(summary);
    });
    await expect(draftFloorCorrection(0, () => true)).rejects.toThrow('已改变');
    expect(first.text).toBe('An existing summary.');
    expect(engineState.running).toBe(false);
  });
});

describe('单楼两步筛选', () => {
  const original = settings.apiSettings.floorFilter;
  const retries = settings.apiSettings.summaryMaxRetries;
  const pick = JSON.stringify({ 人物: ['P1'], 物品: ['I1'], 地点: ['L1'] });
  const empty = JSON.stringify({ 人物: [], 物品: [], 地点: [] });
  const main = () => vi.mocked(client.requestViaMainApi);
  const texts = (n: number) => main().mock.calls[n][0].map(m => m.content).join('\n');
  let chat: STMessage[];
  beforeEach(() => {
    settings.apiSettings.floorFilter = { enabled: true, continuous: false, channelId: '' };
    settings.apiSettings.summaryMaxRetries = 0;
    const old = leaf();
    old.delta = {
      npcs: { add: [
        { name: '甲守卫', aliases: ['甲哥'], outfit: '甲号长袍' },
        { name: '乙信使', aliases: ['乙乙'], outfit: '乙号短衣' },
      ] },
      items: { add: [
        { name: '旧钥匙', desc: '空心细柄' }, { name: '铜钱', desc: '圆形方孔' },
        { name: '隐匿挂件', desc: '隐藏条目详情', hidden: true, keywords: ['月牙坠'], holder: '甲守卫',
          history: '旧城购入', carried: false, location: '北屋木匣', qty: 2 },
      ] },
      scenes: { add: [{ path: ['北城'], desc: '高墙围绕北城' }, { path: ['东镇'], desc: '低墙围绕东镇' }] },
      lifeDetails: { add: [{ subject: '甲守卫', text: '爱喝茶' }, { subject: '乙信使', text: '只喝水' }] },
    };
    chat = [message(true, { mes: '上轮问题' }), message(false, { mes: '上轮回应', extra: { bbs_leaf: old } }),
      message(true, { mes: '本轮问题' }), message(false, { mes: '本轮回应' })];
    useChat(chat);
  });
  afterEach(() => {
    resetFilter();
    settings.apiSettings.floorFilter = original;
    settings.apiSettings.summaryMaxRetries = retries;
  });
  async function review() {
    for (let i = 0; i < 80 && filterDialog.value?.stage !== '待确认'; i++) await Promise.resolve();
    expect(filterDialog.value?.stage, engineState.lastError).toBe('待确认');
    return filterDialog.value!;
  }
  it('确认前只发精简目录，人工补选与取消决定第二次材料和生活档案短编号', async () => {
    const world = vi.mocked(context.getCheckWorldInfo);
    main().mockResolvedValueOnce(pick).mockResolvedValueOnce(JSON.stringify({ ...summary,
      lifeDetails: { update: [{ id: 'd1', text: '改喝牛奶' }] },
      npcs: { update: [{ name: '乙信使', outfit: '新衣' }] }, items: { add: [{ name: '新信件' }] } }));
    const run = summarizeFloor(3);
    const r = await review();
    expect(main()).toHaveBeenCalledOnce();
    expect(world).not.toHaveBeenCalled();
    expect(chat[3].extra?.bbs_leaf).toBeUndefined();
    expect(r.rows.find(row => row.name === '隐匿挂件')).toMatchObject({ id: 'I3', keywords: '月牙坠' });
    expect(texts(0)).toContain('I3 隐匿挂件 月牙坠 · 甲守卫 · 北屋木匣');
    expect(texts(0)).not.toMatch(/旧城购入|隐匿挂件 获得/);
    expect(r.suggested).toEqual(new Set(['P1','I1','L1']));
    for (const label of ['上轮问题','上轮回应','本轮问题','本轮回应','甲哥','乙乙','旧钥匙','铜钱','东镇']) expect(texts(0)).toContain(label);
    for (const label of ['甲号长袍','空心细柄','只喝水','隐藏条目详情','低墙围绕东镇',leaf().text]) expect(texts(0)).not.toContain(label);
    const town = r.rows.find(row => row.name === '东镇')!;
    confirmFilter(r, new Set(['P2','I2',town.id]));
    confirmFilter(r, new Set());
    await run;
    expect(engineState.lastError).toBe('');
    expect(main()).toHaveBeenCalledTimes(2);
    expect(r.stage).toBe('完成');
    for (const label of ['甲守卫','乙号短衣','圆形方孔','只喝水','低墙围绕东镇','〔索引〕']) expect(texts(1)).toContain(label);
    expect(texts(1)).toContain('〔索引〕隐匿挂件');
    for (const label of ['甲号长袍','空心细柄','爱喝茶','高墙围绕北城','隐匿挂件 获得','隐藏条目详情','月牙坠','旧城购入','北屋木匣']) expect(texts(1)).not.toContain(label);
    const written = chat[3].extra!.bbs_leaf!;
    expect(written.text).toBe(summary.summary);
    expect(written.delta.lifeDetails?.update?.[0].id).toContain('first-page');
    expect(memory.lifeDetails.map(row => row.text)).toEqual(['爱喝茶', '改喝牛奶']);
  });
  it.each([false, true])('隐藏物品可手动补选或直接连发，详情和日志一同展开，保留隐藏标记（连发 %s）', async continuous => {
    settings.apiSettings.floorFilter.continuous = continuous;
    const pickHidden = JSON.stringify({ 人物: [], 物品: ['I3'], 地点: [] });
    main().mockResolvedValueOnce(continuous ? pickHidden : empty).mockResolvedValueOnce(JSON.stringify({
      ...summary, items: { update: [{ name: '隐匿挂件', qty: 1, hidden: false }] },
    }));
    const run = summarizeFloor(3);
    if (!continuous) {
      const report = await review();
      expect(report.suggested.size).toBe(0);
      confirmFilter(report, new Set(['I3']));
    }
    await run;
    expect(engineState.lastError).toBe('');
    expect(main()).toHaveBeenCalledTimes(2);
    expect(texts(1)).toContain('隐匿挂件 ×2 [存:北屋木匣] —— 隐藏条目详情');
    expect(texts(1)).toContain('持有人:甲守卫；关键词:月牙坠；历史起源:旧城购入');
    expect(texts(1)).toContain('隐匿挂件 获得(×2)');
    expect(texts(1)).not.toMatch(/〔索引〕隐匿挂件|铜钱 获得|旧钥匙 获得/);
    expect(memory.items.find(it => it.name === '隐匿挂件')).toMatchObject({ qty: 1, hidden: true });
  });
  it('手动取消模型推荐的隐藏物品时，自定义模板也只收到名称索引', async () => {
    const previous = settings.apiSettings.prompts.summary;
    settings.apiSettings.prompts.summary = '{{items_block}}\n{{itemlog_block}}';
    try {
      main().mockResolvedValueOnce(JSON.stringify({ 人物: [], 物品: ['I3'], 地点: [] }));
      const run = summarizeFloor(3);
      const report = await review();
      expect(report.selected.has('I3')).toBe(true);
      confirmFilter(report, new Set());
      await run;
      expect(texts(1)).toContain('〔索引〕隐匿挂件');
      expect(texts(1)).not.toMatch(/隐匿挂件 获得|隐藏条目详情|月牙坠|旧城购入|北屋木匣/);
    } finally { settings.apiSettings.prompts.summary = previous; }
  });
  it('关闭两步筛选后单楼摘要仍排除隐藏物品和日志', async () => {
    settings.apiSettings.floorFilter.enabled = false;
    await summarizeFloor(3);
    expect(main()).toHaveBeenCalledOnce();
    expect(texts(0)).toContain('铜钱 获得');
    expect(texts(0)).not.toMatch(/隐匿挂件|隐藏条目详情|月牙坠|旧城购入|北屋木匣/);
  });
  it('自动单楼同样等待确认，取消不会发第二步、隐藏楼层或生成恢复记录', async () => {
    chat.push(message(true));
    main().mockResolvedValueOnce(pick);
    const before = JSON.stringify(chat);
    const run = maybeSummarizePrevAi(false);
    const report = await review();
    cancelFilter(report);
    await run;
    expect(main()).toHaveBeenCalledOnce();
    expect(report.stage).toBe('已取消');
    expect(summaryResponses).toHaveLength(0);
    expect(engineState.running).toBe(false);
    expect(JSON.stringify(chat)).toBe(before);
  });
  it('主 API 后台筛选时不弹窗，取消释放任务，晚到的选项不再弹窗', async () => {
    let finish!: (raw: string) => void;
    main().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const run = summarizeFloor(3);
    for (let i = 0; i < 60 && !lastFilter.value?.first; i++) await Promise.resolve();
    expect(lastFilter.value?.stage).toBe('筛选中');
    expect(filterDialog.value).toBeNull();
    cancelFilter(lastFilter.value);
    await run;
    expect(lastFilter.value?.stage).toBe('已取消');
    expect(engineState.running).toBe(false);
    finish(pick);
    await Promise.resolve();
    expect(filterDialog.value).toBeNull();
    expect(main()).toHaveBeenCalledOnce();
  });
  it.each(['swipe','正文','隐藏','频道','切聊天'])('审核中改变%s会中止旧选择', async source => {
    main().mockResolvedValueOnce(empty);
    const run = summarizeFloor(3);
    const report = await review();
    if (source === 'swipe') chat[3].swipe_id = 2;
    if (source === '正文') chat[1].mes += '变化';
    if (source === '隐藏') memory.items.push({ name: '铜钱', hidden: true } as typeof memory.items[number]);
    if (source === '频道') settings.apiSettings.floorFilter.channelId = 'gone';
    if (source === '切聊天') useChat(chat.slice());
    confirmFilter(report, report.selected);
    await run;
    expect(report.stage).toBe('失败');
    expect(main()).toHaveBeenCalledOnce();
    expect(chat[3].extra?.bbs_leaf).toBeUndefined();
  });
  it('连发只用于正式操作，第二次解析失败仅重试摘要', async () => {
    settings.apiSettings.floorFilter.continuous = true;
    settings.apiSettings.summaryMaxRetries = 1;
    main().mockResolvedValueOnce(pick).mockResolvedValueOnce('malformed');
    await summarizeFloor(3);
    expect(main()).toHaveBeenCalledTimes(3);
    expect(texts(1)).toBe(texts(2));
    expect(lastFilter.value?.second).toHaveLength(2);
    expect(filterDialog.value).toBeNull();
    expect(chat[3].extra?.bbs_leaf?.text).toBe(summary.summary);
  });
  it('历史楼试跑排除未来档案、始终停顿、不改旧叶或返回记录', async () => {
    settings.apiSettings.floorFilter.continuous = true;
    const old = { ...leaf(), id: 'old' };
    const future = { ...leaf(), id: 'later', delta: { npcs: { add: [{ name: '未来的角色' }] } } };
    chat[3].extra = { bbs_leaf: old };
    chat.push(message(false, { mes: '未来的正文', extra: { bbs_leaf: future } }));
    const before = JSON.stringify(chat);
    main().mockResolvedValueOnce(pick);
    const run = trialFloor(3);
    const r = await review();
    expect(r.trial).toBe(true);
    confirmFilter(r, r.selected);
    await run;
    expect(r.result).toContain(summary.summary);
    expect(texts(0) + texts(1)).not.toMatch(/未来的(角色|正文)/);
    expect(chat[3].extra.bbs_leaf).toBe(old);
    expect(JSON.stringify(chat)).toBe(before);
    expect(summaryResponses).toHaveLength(0);
    expect(filterDialog.value).toBe(r);
  });
  it('第一步可走独立副渠道，第二步沿用正式重摘渠道并记录实际用量', async () => {
    const c = { ...settings.newChannel(), model: 'selector', url: 'https://synthetic.invalid' };
    const aux = vi.spyOn(client, 'requestCompletion').mockImplementation(async (_, __, opts) => {
      opts?.onUsage?.({ input: 321, output: 18 });
      return pick;
    });
    settings.apiSettings.channels.push(c);
    settings.apiSettings.floorFilter.channelId = c.id;
    settings.apiSettings.floorFilter.continuous = true;
    const old = { ...leaf(), id: 'old' };
    chat[3].extra = { bbs_leaf: old };
    try {
      expect(await regenerateFloor(3)).toBe(true);
      expect(aux).toHaveBeenCalledOnce();
      expect(main()).toHaveBeenCalledOnce();
      expect(lastFilter.value?.first?.usage).toEqual({ input: 321, output: 18 });
      expect(lastFilter.value?.second[0].estimate).toBeGreaterThan(100);
      expect(chat[3].extra.bbs_leaf).toMatchObject({ id: 'old', text: summary.summary });
    } finally { settings.apiSettings.channels.pop(); }
  });
  it('批量补摘失败转逐楼也不启用筛选', async () => {
    chat.push(message(true), message());
    main().mockResolvedValueOnce('bad batch');
    expect(await batchBackfill({ floors: [3, 5] })).toMatchObject({ done: 2 });
    expect(main()).toHaveBeenCalledTimes(3);
    expect(lastFilter.value).toBeNull();
    expect(texts(1)).toContain('甲号长袍');
  });
  it('移动已展开的地点不得连带改写未展开的下级', async () => {
    chat[1].extra!.bbs_leaf!.delta.scenes!.add!.push({ path: ['北城', '城门'], desc: '城门建筑' });
    settings.apiSettings.floorFilter.continuous = true;
    main().mockImplementationOnce(async msgs => {
      const id = msgs[1].content.match(/(L[0-9]+) 北城\n/)![1];
      return JSON.stringify({ 人物: [], 物品: [], 地点: [id] });
    }).mockResolvedValueOnce(JSON.stringify({ ...summary,
      scenes: { reparent: [{ node: ['北城'], newPath: ['大区', '北城'] }] } }));
    await summarizeFloor(3);
    expect(engineState.lastError).toContain('北城 › 城门');
    expect(chat[3].extra?.bbs_leaf).toBeUndefined();
  });
  it('独立筛选渠道删除后不回落到主渠道', async () => {
    settings.apiSettings.floorFilter.channelId = 'deleted';
    await summarizeFloor(3);
    expect(main()).not.toHaveBeenCalled();
    expect(engineState.lastError).toContain('渠道已失效');
  });
  it.each(['{}', '{"人物":["I1"],"物品":[],"地点":[]}', '{"人物":[],"物品":["I30"],"地点":[]}'])('无效筛选不得回落到全量 %s', async invalid => {
    main().mockResolvedValueOnce(invalid);
    settings.apiSettings.floorFilter.continuous = true;
    await summarizeFloor(3);
    expect(main()).toHaveBeenCalledOnce();
    expect(lastFilter.value?.stage).toBe('失败');
    expect(filterDialog.value?.raw).toBe(invalid);
  });
  it.each([
    { items: { update: [{ name: '铜钱', qty: 3 }] } },
    { items: { add: [{ name: '隐匿挂件' }] } },
    { npcs: { add: [{ name: '甲哥' }] } },
    { npcs: { remove: ['乙信使'] } },
    { scenes: { update: [{ path: ['北城'], desc: '错误变化' }] } },
  ])('拒写未展开条目，修正原返回后可复用 %j', async delta => {
    const old = { ...leaf(), id: 'old' };
    chat[3].extra = { bbs_leaf: old };
    settings.apiSettings.floorFilter.continuous = true;
    main().mockResolvedValueOnce(empty).mockResolvedValueOnce(JSON.stringify({ ...summary, ...delta }));
    expect(await regenerateFloor(3)).toBe(false);
    expect(engineState.lastError).toContain('已阻止覆盖');
    expect(chat[3].extra.bbs_leaf).toBe(old);
    const record = summaryResponses[0];
    await expect(recoverSummaryResponse(record, JSON.stringify({ ...summary, ...delta }))).rejects.toThrow('已阻止覆盖');
    await recoverSummaryResponse(record, JSON.stringify(summary));
    expect(main()).toHaveBeenCalledTimes(2);
    expect(chat[3].extra.bbs_leaf?.text).toBe(summary.summary);
  });
});
