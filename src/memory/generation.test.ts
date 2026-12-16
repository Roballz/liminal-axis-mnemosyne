import { beforeEach, expect, test, vi } from 'vitest';
import { prepareGeneration } from './generation';

const mocks = vi.hoisted(() => ({
  scope: 'chat-a', chat: [] as unknown[], active: true, installed: true,
  backlog: vi.fn(), sync: vi.fn(), history: vi.fn(), refresh: vi.fn(), recall: vi.fn(),
}));
vi.mock('@/api/settings', () => ({ engineActiveHere: () => mocks.active }));
vi.mock('@/mnemosyne/bridge', () => ({ hostScope: () => mocks.scope,
  dailyInstalled: () => mocks.installed, syncDaily: mocks.sync, preparePromptHistory: mocks.history }));
vi.mock('@/st/context', () => ({ getContext: () => ({ chat: mocks.chat }) }));
vi.mock('./engine', () => ({ handleGenerationIntercept: mocks.backlog }));
vi.mock('./inject', () => ({ refreshInjection: mocks.refresh }));
vi.mock('./vector/recall', () => ({ runVectorRecall: mocks.recall,
  shouldRecallForType: (type: string) => !['quiet', 'continue', 'impersonate'].includes(type) }));
beforeEach(() => {
  vi.resetAllMocks(); mocks.scope = 'chat-a'; mocks.chat = []; mocks.active = mocks.installed = true;
  mocks.backlog.mockResolvedValue(false); mocks.sync.mockResolvedValue(undefined);
  mocks.history.mockResolvedValue(false);
  mocks.recall.mockResolvedValue({ status: '无需召回' });
  mocks.refresh.mockReturnValue({ stats: { nodes: 0, candidates: 0, missing: 0, chars: 0 }, history: '', written: true });
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('先完成基础归档再召回，放行前按当前权限刷新一次', async () => {
  const pending = deferred(), abort = vi.fn(); mocks.sync.mockReturnValueOnce(pending.promise);
  const generation = prepareGeneration(abort, 'swipe');
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
  expect(mocks.refresh).not.toHaveBeenCalled(); expect(mocks.recall).not.toHaveBeenCalled();
  pending.resolve(); await generation;
  expect(mocks.refresh).toHaveBeenCalledOnce(); expect(mocks.recall).toHaveBeenCalledOnce();
  expect(mocks.refresh.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.recall.mock.invocationCallOrder[0]);
  expect(abort).not.toHaveBeenCalled();
});

test('地图计算仅在单轮同步和最后的权限刷新之间共享，续写核验前情但不重跑召回', async () => {
  const abort = vi.fn();
  for (const kind of ['normal', 'regenerate', 'swipe']) {
    await prepareGeneration(abort, kind);
    expect(mocks.sync.mock.lastCall![0]).toBe(mocks.refresh.mock.lastCall![0]);
  }
  expect(new Set(mocks.sync.mock.calls.map(call => call[0])).size).toBe(3);
  await prepareGeneration(abort, 'continue');
  expect(mocks.refresh).toHaveBeenCalledTimes(4); expect(mocks.recall).toHaveBeenCalledTimes(3);
  expect(abort).not.toHaveBeenCalled();
});

test.each(['backlog', 'sync', 'history', 'recall'] as const)('在 %s 等待期间切聊天只中止旧生成，不触碰新聊天槽', async stage => {
  const pending = deferred(), abort = vi.fn(); mocks[stage].mockReturnValueOnce(pending.promise);
  const generation = prepareGeneration(abort, 'regenerate');
  await vi.waitFor(() => expect(mocks[stage]).toHaveBeenCalledOnce());
  const refreshes = mocks.refresh.mock.calls.length, recalls = mocks.recall.mock.calls.length;
  mocks.scope = 'chat-b'; mocks.chat = []; pending.resolve(); await generation;
  expect(abort).toHaveBeenCalledWith(true);
  expect(mocks.refresh).toHaveBeenCalledTimes(refreshes); expect(mocks.recall).toHaveBeenCalledTimes(recalls);
});

test('相同聊天名重新加载了 chat 数组也中止旧生成', async () => {
  const pending = deferred(), abort = vi.fn(); mocks.sync.mockReturnValueOnce(pending.promise);
  const generation = prepareGeneration(abort, 'normal');
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
  mocks.chat = []; pending.resolve(); await generation;
  expect(abort).toHaveBeenCalledWith(true); expect(mocks.refresh).not.toHaveBeenCalled();
});

test.each(['quiet', 'impersonate'])('%s 保持原有不准备基础注入/召回的范围', async type => {
  await prepareGeneration(vi.fn(), type);
  expect(mocks.sync).not.toHaveBeenCalled(); expect(mocks.recall).not.toHaveBeenCalled();
});

test('积压已拦截时不归档或召回', async () => {
  mocks.backlog.mockResolvedValueOnce(true); await prepareGeneration(vi.fn(), 'normal');
  expect(mocks.sync).not.toHaveBeenCalled(); expect(mocks.recall).not.toHaveBeenCalled();
});

test.each(['active', 'installed'] as const)('%s 关闭时不启动新增归档', async flag => {
  mocks[flag] = false; await prepareGeneration(vi.fn(), 'normal');
  expect(mocks.sync).not.toHaveBeenCalled(); expect(mocks.refresh).not.toHaveBeenCalled();
});

test('召回意外抛错也执行最后一次基础注入并暂停正文', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    mocks.recall.mockRejectedValueOnce(new Error('合成故障'));
    const abort = vi.fn();
    await prepareGeneration(abort, 'normal');
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(abort).toHaveBeenCalledWith(true);
  } finally { warning.mockRestore(); }
});

test.each(['召回失败', '已取消'])('%s 使用当次回执中止，不受上一次成功影响', async status => {
  const abort = vi.fn();
  mocks.recall.mockResolvedValueOnce({ status: '召回完成', text: '有效召回' })
    .mockResolvedValueOnce({ status, reason: 'Query 重写' });
  await prepareGeneration(abort, 'normal');
  expect(abort).not.toHaveBeenCalled();
  await prepareGeneration(abort, 'regenerate');
  expect(abort).toHaveBeenCalledExactlyOnceWith(true);
});

test.each(['跳过', '未命中', '复用缓存', '无需召回'])('正常%s、首次聊天无前情不拦截', async status => {
  const abort = vi.fn();
  mocks.recall.mockResolvedValueOnce({ status });
  await prepareGeneration(abort, 'normal');
  expect(abort).not.toHaveBeenCalled();
});

test.each(['history', 'refresh'])('%s 意外抛错不能放行', async step => {
  const abort = vi.fn();
  mocks[step as 'history' | 'refresh'].mockImplementationOnce(() => { throw new Error('模拟异常'); });
  await prepareGeneration(abort, 'normal');
  expect(abort).toHaveBeenCalledExactlyOnceWith(true);
});

test('召回间候选消失不当作新聊天，不能回填原文', async () => {
  mocks.sync.mockImplementationOnce(memo => { memo.history = { chars: 500 }; });
  const abort = vi.fn();
  await prepareGeneration(abort, 'regenerate');
  expect(abort).toHaveBeenCalledExactlyOnceWith(true);
  expect(mocks.sync).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledOnce();
});
