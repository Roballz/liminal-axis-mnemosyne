import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiChannel } from '@/api/settings';
import * as context from '@/st/context';
import type { STContext } from '@/st/context';
import { buildResummaryPrompt, buildSummaryThinking } from '@/memory/prompts';
import { buildRequestBody, requestCompletion, requestViaMainApi } from './client';

const channel: ApiChannel = {
  id: 'ch1',
  name: '测试渠道',
  url: 'https://api.example.com',
  key: 'k',
  model: 'm',
  temperature: 1,
  maxTokens: 1024,
  timeoutSec: 60,
  stream: false,
  prefill: true,
  excludeParams: [],
  reasoningEffort: '',
};

describe('buildRequestBody:思考强度与两条源分支', () => {
  const msgs = [{ role: 'user' as const, content: 'hi' }];
  const build = (over: Partial<ApiChannel> = {}) =>
    buildRequestBody({ ...channel, ...over }, msgs, 'https://api.example.com/v1', false);

  it('未设思考强度 → 走 openai 源(除新增的 tool_choice 外,请求体与加功能前一致)', () => {
    expect(build()).toEqual({
      chat_completion_source: 'openai',
      reverse_proxy: 'https://api.example.com/v1',
      proxy_password: 'k',
      model: 'm',
      messages: msgs,
      temperature: 1,
      max_tokens: 1024,
      stream: false,
      tool_choice: 'none',
      presence_penalty: 0,
      frequency_penalty: 0,
    });
  });

  it('两条源分支都带 tool_choice:none(给防截断类 fetch 拦截器的放行握手)', () => {
    // Dramatron 等拦截器看到调用方自带 tool_choice 就不注入合成工具;
    // 若用户真想让第三方改写,可用 excludeParams 删掉它。
    expect(build().tool_choice).toBe('none');
    expect(build({ reasoningEffort: 'high' }).tool_choice).toBe('none');
    expect(build({ excludeParams: ['tool_choice'] }).tool_choice).toBeUndefined();
  });

  it('设了思考强度 → 切 custom 源,并经 custom_include_body 透传', () => {
    const body = build({ reasoningEffort: 'high' });
    expect(body.chat_completion_source).toBe('custom');
    expect(body.custom_url).toBe('https://api.example.com/v1');
    // 顶层不发 reasoning_effort:openai/custom 源都卡模型名白名单,
    // 模型名恰好命中时会覆盖掉我们真正想发的值
    expect(body.reasoning_effort).toBeUndefined();
    expect(JSON.parse(body.custom_include_body as string)).toEqual({ reasoning_effort: 'high' });
  });

  it('custom 源必须靠 header 带 key:proxy_password 在该源下不被读取', () => {
    const body = build({ reasoningEffort: 'high' });
    expect(body.proxy_password).toBeUndefined();
    expect(JSON.parse(body.custom_include_headers as string)).toEqual({
      Authorization: 'Bearer k',
    });
  });

  it('key 含 YAML 元字符时仍能安全注入(靠 JSON.stringify 转义)', () => {
    // 手拼 YAML 会在这类 key 上解析失败;而 ST 的 mergeObjectWithYaml 是静默忽略,
    // header 注入失败 → 退回读 ST 自己的 Custom 密钥 → 可能把别家的 key 发到本端点。
    const nasty = 'sk-a:b#c{d}e*f "g"';
    const body = build({ reasoningEffort: 'high', key: nasty });
    expect(JSON.parse(body.custom_include_headers as string).Authorization).toBe(`Bearer ${nasty}`);
  });

  it('空白字符串视同未设(不误切 custom 源)', () => {
    expect(build({ reasoningEffort: '   ' }).chat_completion_source).toBe('openai');
  });

  it('取值不做白名单:非常规值原样透传', () => {
    const body = build({ reasoningEffort: '我自己的档位' });
    expect(JSON.parse(body.custom_include_body as string).reasoning_effort).toBe('我自己的档位');
  });

  it('excludeParams 在两条分支下都照常生效', () => {
    expect(build({ excludeParams: ['temperature'] }).temperature).toBeUndefined();
    expect(
      build({ excludeParams: ['temperature'], reasoningEffort: 'high' }).temperature,
    ).toBeUndefined();
  });
});

describe('summary prefill transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    [true, false], [false, false],
    [true, true], [false, true],
  ] as const)('applies prefill only to L0 and accepts legacy replies (prefill=%s, stream=%s)', async (prefill, stream) => {
    vi.spyOn(context, 'getContext').mockReturnValue({
      getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
    } as unknown as STContext);
    const raw = '<thinking>F1 | verified</thinking>{"summary":"Verified facts."}';
    const response = stream
      ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: raw } }] })}\n\ndata: [DONE]\n\n`)
      : Response.json({ choices: [{ message: { content: raw } }] });
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(response.clone()).mockResolvedValueOnce(response);
    vi.stubGlobal('fetch', fetchMock);
    const leaf = buildSummaryThinking('User');
    const messages = [
      { role: 'system' as const, content: 'Task schema and rules.' },
      { role: 'user' as const, content: 'Summarize the supplied text.' },
      { role: 'system' as const, content: leaf.checklist },
      { role: 'assistant' as const, content: leaf.prefill },
    ];

    expect(await requestCompletion({ ...channel, prefill, stream }, messages)).toBe(raw);
    const body = JSON.parse(fetchMock.mock.calls[0][1]?.body as string);
    expect(body.messages).toEqual(prefill ? messages : messages.slice(0, -1));
    expect(messages).toHaveLength(4);

    const parts = buildResummaryPrompt({ user: 'User', char: 'Character', content: 'Facts.', level: 2 });
    const higher = [
      { role: 'system' as const, content: parts.system },
      { role: 'system' as const, content: parts.checklist },
      { role: 'user' as const, content: parts.user },
    ];
    expect(await requestCompletion({ ...channel, prefill, stream }, higher)).toBe(raw);
    const sent = JSON.parse(fetchMock.mock.calls[1][1]?.body as string);
    expect(sent.messages).toEqual(higher);
    expect(JSON.stringify(sent.messages)).not.toMatch(/thinking|预填充|prefill|检查记录/i);
  });
});


describe('event response review transport', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  const messages = [{ role: 'user' as const, content: 'synthetic event only' }];
  it.each([false, true])('retains malformed/empty response text with stream=%s and does not weaken default empty checks', async stream => {
    vi.spyOn(context, 'getContext').mockReturnValue({ getRequestHeaders: () => ({}) } as STContext);
    let raw = '  {"title":"unfinished';
    vi.stubGlobal('fetch', vi.fn(async () => stream
      // Deliberately no final newline: the last delta must not be discarded.
      ? new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: raw } }] })}`)
      : Response.json({ choices: [{ message: { content: raw } }] })));
    expect(await requestCompletion({ ...channel, stream }, messages, { reviewResponse: true })).toBe(raw);
    raw = '  ';
    expect(await requestCompletion({ ...channel, stream }, messages, { reviewResponse: true })).toBe(raw);
    await expect(requestCompletion({ ...channel, stream }, messages)).rejects.toThrow('空内容');
  });
  it('main API review retains empty text while default callers still reject it', async () => {
    const generateRaw = vi.fn(async () => '');
    vi.spyOn(context, 'getContext').mockReturnValue({ generateRaw } as unknown as STContext);
    expect(await requestViaMainApi(messages, { reviewResponse: true })).toBe('');
    await expect(requestViaMainApi(messages)).rejects.toThrow('空内容');
    generateRaw.mockResolvedValue('  invalid  ');
    expect(await requestViaMainApi(messages, { reviewResponse: true })).toBe('  invalid  ');
  });
  it('review does not disguise HTTP failure as a successful empty model response', async () => {
    vi.spyOn(context, 'getContext').mockReturnValue({ getRequestHeaders: () => ({}) } as STContext);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('synthetic outage', { status: 503 })));
    await expect(requestCompletion(channel, messages, { reviewResponse: true })).rejects.toThrow('503');
  });
});

describe('按请求读取实际用量', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it.each([false, true])('兼容 JSON 和流式末尾的 usage，stream=%s', async stream => {
    vi.spyOn(context, 'getContext').mockReturnValue({ getRequestHeaders: () => ({}) } as unknown as STContext);
    const onUsage = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream
      ? 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"usage":{"prompt_tokens":123,"completion_tokens":12},"choices":[]}\n\ndata: [DONE]\n\n'
      : '{"usage":{"input_tokens":123,"output_tokens":12},"choices":[{"message":{"content":"ok"}}]}')));
    expect(await requestCompletion({ ...channel, stream }, [{ role: 'user', content: 'test' }], { onUsage })).toBe('ok');
    expect(onUsage).toHaveBeenCalledWith({ input: 123, output: 12 });
  });
});
