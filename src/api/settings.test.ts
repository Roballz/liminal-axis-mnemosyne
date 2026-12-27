import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ ctx: { extensionSettings: {} as Record<string, unknown>, saveSettingsDebounced: vi.fn() } }));
vi.mock('@/st/context', () => ({ getContext: () => mock.ctx }));
let storage: Map<string, string>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules(); storage = new Map(); mock.ctx.extensionSettings = {};
  mock.ctx.saveSettingsDebounced.mockClear();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v), removeItem: (k: string) => storage.delete(k) });
  vi.stubGlobal('window', { addEventListener: vi.fn(), dispatchEvent: vi.fn() });
});
afterEach(async () => {
  await (await import('vue')).nextTick();
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});
it('新安装默认关闭成功预览', async () => {
  const { apiSettings, hydrateSettings } = await import('./settings');
  expect(apiSettings.summarySuccessPreviewEnabled).toBe(false);
  hydrateSettings();
  expect(apiSettings.summarySuccessPreviewEnabled).toBe(false);
});
it('旧召回配置默认启用 PageRank，关闭后重载保持关闭和原候选预算', async () => {
  mock.ctx.extensionSettings.mnemosyne_daily = { vector: { recall: { bm25Candidates: 12 } } };
  let settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.vector.recall.pageRankEnabled).toBe(true);
  settings.apiSettings.vector.recall.pageRankEnabled = false;
  await (await import('vue')).nextTick();
  settings.flushSettingsNow();
  vi.resetModules();
  settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.vector.recall).toMatchObject({ pageRankEnabled: false, bm25Candidates: 12 });
});
it('缺失的破限配置跟随内置默认,不自动开启 Query 破限', async () => {
  mock.ctx.extensionSettings.mnemosyne_daily = { prompts: { summary: '保留摘要模板' } };
  const { apiSettings, hydrateSettings } = await import('./settings'); hydrateSettings();
  expect(apiSettings.prompts.jailbreak).toBe('');
  expect(apiSettings.resummaryJailbreak).toBe(true);
  expect(apiSettings.prompts.summary).toBe('保留摘要模板');
  expect(apiSettings.vector.queryRewriteJailbreak).toBe(false);
});
it.each(['', '  自定义破限正文  ', '<sanctuary_override_directive>已保存旧文本</sanctuary_override_directive>'])
('升级/保存/重载保留原始破限值 %s 和用户开关', async jailbreak => {
  mock.ctx.extensionSettings.mnemosyne_daily = {
    prompts: { jailbreak, summary: '保留摘要模板' }, vector: { queryRewriteJailbreak: true },
  };
  let settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.prompts.jailbreak).toBe(jailbreak);
  expect(settings.apiSettings.vector.queryRewriteJailbreak).toBe(true);
  settings.apiSettings.resummaryJailbreak = false;
  settings.apiSettings.vector.queryRewriteJailbreak = false;
  await (await import('vue')).nextTick();
  settings.flushSettingsNow();
  const saved = JSON.parse(JSON.stringify(mock.ctx.extensionSettings.mnemosyne_daily));
  vi.resetModules(); mock.ctx.extensionSettings = { mnemosyne_daily: saved };
  settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.prompts.jailbreak).toBe(jailbreak);
  expect(settings.apiSettings.prompts.summary).toBe('保留摘要模板');
  expect(settings.apiSettings.vector.queryRewriteJailbreak).toBe(false);
  expect(settings.apiSettings.resummaryJailbreak).toBe(false);
});
it.each([undefined, null, 'true', 1])('旧配置缺失或非法值 %s 都关闭', async value => {
  mock.ctx.extensionSettings.mnemosyne_daily = { summarySuccessPreviewEnabled: value };
  const { apiSettings, hydrateSettings } = await import('./settings'); hydrateSettings();
  expect(apiSettings.summarySuccessPreviewEnabled).toBe(false);
});
it('开关写入宿主设置；JSON导出/重新载入保留 true 和 false', async () => {
  let settings = await import('./settings'); settings.hydrateSettings();
  for (const enabled of [true, false]) {
    settings.apiSettings.summarySuccessPreviewEnabled = enabled;
    await (await import('vue')).nextTick();
    settings.flushSettingsNow();
    const exported = JSON.stringify(mock.ctx.extensionSettings.mnemosyne_daily);
    expect(JSON.parse(exported).summarySuccessPreviewEnabled).toBe(enabled);
    vi.resetModules(); mock.ctx.extensionSettings = { mnemosyne_daily: JSON.parse(exported) };
    settings = await import('./settings'); settings.hydrateSettings();
    expect(settings.apiSettings.summarySuccessPreviewEnabled).toBe(enabled);
  }
});
it('旧本地存储迁移缺字段时默认关闭', async () => {
  storage.set('bbs.api.v1', JSON.stringify({ enabled: true }));
  const { apiSettings, hydrateSettings } = await import('./settings'); hydrateSettings();
  expect(apiSettings.summarySuccessPreviewEnabled).toBe(false);
  expect((mock.ctx.extensionSettings.mnemosyne_daily as any).summarySuccessPreviewEnabled).toBe(false);
});
it('正文边界旧配置默认、非法值回退与保存重载', async () => {
  mock.ctx.extensionSettings.mnemosyne_daily = { bodyStartTag: '<bad>', bodyEndTag: 5 };
  let settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.bodyStartTag).toBe('bbs_start');
  expect(settings.apiSettings.bodyEndTag).toBe('bbs_end');
  settings.apiSettings.bodyStartTag = 'globalTime'; settings.apiSettings.bodyEndTag = 'endTime';
  await (await import('vue')).nextTick();
  settings.flushSettingsNow();
  const saved = JSON.parse(JSON.stringify(mock.ctx.extensionSettings.mnemosyne_daily));
  expect(saved).toMatchObject({ bodyStartTag: 'globalTime', bodyEndTag: 'endTime' });
  vi.resetModules(); mock.ctx.extensionSettings = { mnemosyne_daily: saved };
  settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.bodyStartTag).toBe('globalTime');
  expect(settings.apiSettings.bodyEndTag).toBe('endTime');
});

it('旧配置默认关闭自动切换；不完整或非法的任务配置独立补全', async () => {
  mock.ctx.extensionSettings.mnemosyne_daily = {
    assignments: { summary: '' }, fallbacks: { summary: { enabled: 'true', channelId: 3 } },
  };
  const { apiSettings, hydrateSettings } = await import('./settings'); hydrateSettings();
  expect(apiSettings.assignments).toEqual({ summary: '', resummary: '' });
  expect(apiSettings.fallbacks).toEqual({
    summary: { enabled: false, channelId: '' }, resummary: { enabled: false, channelId: '' },
  });
});

it('摘要与总结的首选和备用配置分别保存，JSON 导出重载不丢失', async () => {
  let settings = await import('./settings'); settings.hydrateSettings();
  settings.apiSettings.channels.push({ ...settings.newChannel(), id: 'a' }, { ...settings.newChannel(), id: 'b' });
  settings.apiSettings.assignments = { summary: 'a', resummary: 'b' };
  settings.apiSettings.fallbacks = {
    summary: { enabled: true, channelId: 'b' }, resummary: { enabled: false, channelId: 'a' },
  };
  await (await import('vue')).nextTick(); settings.flushSettingsNow();
  const saved = JSON.parse(JSON.stringify(mock.ctx.extensionSettings.mnemosyne_daily));
  vi.resetModules(); mock.ctx.extensionSettings = { mnemosyne_daily: saved };
  settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.assignments).toEqual({ summary: 'a', resummary: 'b' });
  expect(settings.apiSettings.fallbacks).toEqual({
    summary: { enabled: true, channelId: 'b' }, resummary: { enabled: false, channelId: 'a' },
  });
});

it('旧存储缺失备用渠道或首选备用相同时关闭切换', async () => {
  mock.ctx.extensionSettings.mnemosyne_daily = {
    channels: [{ id: 'a' }], assignments: { summary: 'a', resummary: 'a' },
    fallbacks: { summary: { enabled: true, channelId: 'missing' }, resummary: { enabled: true, channelId: 'a' } },
  };
  const { apiSettings, hydrateSettings } = await import('./settings'); hydrateSettings();
  expect(apiSettings.fallbacks.summary).toEqual({ enabled: false, channelId: '' });
  expect(apiSettings.fallbacks.resummary).toEqual({ enabled: false, channelId: 'a' });
});

it.each([true, false])('旧场景开关 %s 迁移到两组偏好，关闭隐藏后数值和独立状态仍能保存', async enabled => {
  mock.ctx.extensionSettings.mnemosyne_daily = { vector: { recall: {
    rrfContextEnabled: enabled, rrfAssociationBoost: .25, rrfBm25Exemption: 3, rrfOtherEmbeddingThreshold: .83,
  } } };
  let settings = await import('./settings'); settings.hydrateSettings();
  const cfg = settings.apiSettings.vector.recall;
  expect(cfg).toMatchObject({ localContextEnabled: enabled, rrfContextEnabled: enabled, localParticipantWeight: .45 });
  cfg.localContextEnabled = !enabled;
  cfg.localParticipantWeight = 0;
  settings.flushSettingsNow();
  vi.resetModules();
  settings = await import('./settings'); settings.hydrateSettings();
  expect(settings.apiSettings.vector.recall).toMatchObject({ localContextEnabled: !enabled, rrfContextEnabled: enabled,
    localParticipantWeight: 0, rrfAssociationBoost: .25, rrfBm25Exemption: 3, rrfOtherEmbeddingThreshold: .83 });
});
it('旧设置升级默认单次，主动开启筛选后默认停顿，独立渠道与连发选择可保存', async () => {
  mock.ctx.extensionSettings.mnemosyne_daily = { enabled: true };
  let settings = await import('./settings');
  settings.hydrateSettings();
  expect(settings.apiSettings.floorFilter).toEqual({ enabled: false, continuous: false, channelId: '' });
  settings.apiSettings.floorFilter.enabled = true;
  expect(settings.apiSettings.floorFilter.continuous).toBe(false);
  Object.assign(settings.apiSettings.floorFilter, { continuous: true, channelId: 'select' });
  await (await import('vue')).nextTick();
  settings.flushSettingsNow();
  vi.resetModules();
  settings = await import('./settings');
  settings.hydrateSettings();
  expect(settings.apiSettings.floorFilter).toEqual({ enabled: true, continuous: true, channelId: 'select' });
});
