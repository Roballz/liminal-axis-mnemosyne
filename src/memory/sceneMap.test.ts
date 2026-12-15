import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as context from '@/st/context';
import type { STContext, STMessage } from '@/st/context';
import { apiSettings } from '@/api/settings';
import { appendOpToLatestLeaf, buildSceneLocationIndex, classifyNpcPresence, deriveMemory, finalizeDelta,
  itemReachableAtScene, resolveSceneLocationId, sceneId } from './apply';
import { createNewChatWithCarryover } from './carryover';
import * as inject from './inject';
import { buildSummaryPrompt, buildBatchSummaryPrompt } from './prompts';
import { memory, recomputeDerived } from './store';
import { createEmptyMemory, type StoredDelta, type SceneDelta, type MemScene } from './types';
import { sceneRelations } from './sceneMap';
import { buildSceneOverviewDraft, sceneContext } from './sceneContext';

const original = { injection: { ...apiSettings.injection }, only: apiSettings.summaryOnlyMode,
  keep: apiSettings.keepRecent, prompt: apiSettings.prompts.summary };
let seq = 0;
function message(delta: StoredDelta = {}, mes = '行至门前'): STMessage {
  return { name: '甲', is_user: false, is_system: false, mes,
    extra: { bbs_leaf: { id: 'scene-' + ++seq, text: '到达', delta: structuredClone(delta), createdAt: seq, swipe: 0, v: 1 } } };
}
function useChat(chat: STMessage[]) {
  const ctx = { chat, chatMetadata: {}, name1: '甲', name2: '乙',
    saveChat: vi.fn().mockResolvedValue(undefined), saveMetadataDebounced: vi.fn(),
    saveMetadata: vi.fn().mockResolvedValue(undefined), reloadCurrentChat: vi.fn().mockResolvedValue(undefined),
    getCurrentChatId: () => 'map-test' } as unknown as STContext;
  vi.spyOn(context, 'getContext').mockReturnValue(ctx);
  recomputeDerived();
  return ctx;
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(memory, createEmptyMemory());
  apiSettings.summaryOnlyMode = false;
  Object.assign(apiSettings.injection, { items: true, npcs: true, scenes: true });
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(apiSettings.injection, original.injection);
  apiSettings.summaryOnlyMode = original.only;
  apiSettings.keepRecent = original.keep;
  apiSettings.prompts.summary = original.prompt;
});

const room = (path: string[], desc = '场所'): SceneDelta => ({ path, desc });
const foyer = ['云城', '东楼', '前厅'];
const hall = ['云城', '东楼', '小厅'];
const long = ['云城', '东楼', '长廊'];
const base: StoredDelta = {
  location: '前厅', locationPath: foyer,
  scenes: { add: [
    { ...room(foyer, '有钟摆'), position: '中央', links: [
      { to: ['小厅', '长廊'], rel: '相邻' },
      { to: '小厅', dir: '东北', rel: '连通', via: '前厅侧门', condition: '须登记', way: '单向', kind: '秘密' },
      { to: '西楼 › 书房', dir: '西' },
    ] },
    room(hall, '墙上有画'), room(long), room(['云城', '西楼', '书房']), room(['云城', '东楼', '书房']),
    room(['山城', '古院', '茶室'], '玻璃天窗'),
    { ...room(['山城', '古院', '偏房']), position: '上', links: [{ to: '茶室', rel: '连通', via: '石阶' }] },
  ] },
};
const link = (scenes: MemScene[], from: string[], to: string[]) =>
  sceneRelations(scenes, sceneId(from)).get(sceneId(to));

it('同楼先声明关系再建目标，合并重复与反向，字段增量不抹掉旧值', () => {
  const chat = [message(finalizeDelta(base, [])), message(finalizeDelta({ scenes: { update: [
    { path: hall, links: [{ to: '前厅', rel: '连通', dir: '西南', closed: true }] },
  ] } }, []))];
  const before = deriveMemory(chat, 1).scenes;
  const after = deriveMemory(JSON.parse(JSON.stringify(chat))).scenes;
  expect(link(before, foyer, hall)?.closed).toBeUndefined();
  expect(link(after, foyer, hall)).toEqual({ rel: '相邻且连通', dir: '东北', via: '前厅侧门',
    condition: '须登记', kind: '秘密', way: '单向', closed: true });
  expect(link(after, hall, foyer)).toMatchObject({ dir: '西南', way: '反向', via: '前厅侧门' });
  expect(link(after, long, foyer)).toEqual({ rel: '相邻' });
  expect(link(after, foyer, ['云城', '西楼', '书房'])).toEqual({ dir: '西' });
  expect(link(after, foyer, ['云城', '东楼', '书房'])).toBeUndefined();
  expect(after.find(s => s.name === '前厅')).toMatchObject({ position: '中央', desc: '有钟摆' });
  expect(after.find(s => s.name === '小厅')?.links).toBeUndefined();
  expect(after.flatMap(s => s.links ?? [])).toHaveLength(4);
  chat[1].swipe_id = 1;
  expect(deriveMemory(chat).scenes).toEqual(before);
});

it('不建立空地点、歧义目标、自环或虚构方向，缺位置描述的老节点仍能读取', () => {
  const chat = [message({ scenes: { add: [room(foyer), room(['北楼','门房']), room(['南楼','门房'])] } }),
    message(finalizeDelta({ scenes: { update: [
      { path: foyer, position: '旋转', links: [
        { to: '前厅', rel: '相邻' }, { to: '门房', rel: '连通' }, { to: '不存在', dir: '北' },
        { to: '北楼', dir: '中央' },
      ] }, { path: ['幻影'], position: '中央' },
    ] } }, []))];
  expect(deriveMemory(chat).scenes).toEqual(deriveMemory(chat, 1).scenes);
});

it('手动原子编辑、反向替换与清除，子树移动后两端仍指向唯一新路径', () => {
  const ctx = useChat([message(base)]);
  const moved = ['云城','新馆','小厅'];
  expect(appendOpToLatestLeaf({ scenes: { ops: [
    { op: 'update', path: hall, links: [{ to: '前厅', replace: true, rel: '相邻', dir: '南' }] },
    { op: 'update', path: foyer, position: '' },
    { op: 'reparent', node: ['云城','东楼'], newPath: ['云城','新馆'] },
  ] } })).toBe(true);
  const next = ['云城','新馆','前厅'];
  const scenes = deriveMemory(JSON.parse(JSON.stringify(ctx.chat))).scenes;
  expect(link(scenes, next, moved)).toEqual({ rel: '相邻', dir: '北' });
  expect(scenes.find(s => s.name === '前厅')?.position).toBeUndefined();
  expect(link(scenes, next, ['云城','西楼','书房'])).toMatchObject({ dir: '西' });
  expect(appendOpToLatestLeaf({ scenes: { ops: [{ op: 'update', path: next, links: [{ to: '小厅', remove: true }] }] } })).toBe(true);
  expect(link(memory.scenes, moved, next)).toBeUndefined();
  expect(appendOpToLatestLeaf({ scenes: { ops: [{ op: 'remove', path: ['云城','新馆'] }] } })).toBe(true);
  expect(sceneRelations(memory.scenes, sceneId(['云城','西楼','书房'])).size).toBe(0);
});

it('编辑器改名跟随精确地点引用，保留自由文字、历史视图和旧式移层语义', () => {
  const chat = [message({ ...base, items: { add: [
    { name: '相册', location: '东楼-小厅', carried: false }, { name: '笔记', location: '小厅的柜子里', carried: false },
  ] }, npcs: { add: [{ name: '乙', location: '云城-东楼-小厅' }] } })];
  const move = { op: 'reparent' as const, node: ['云城','东楼'], newPath: ['云城','新楼'] };
  const old = deriveMemory([...chat, message({ scenes: { ops: [move] } })]);
  expect(old.items[0].location).toBe('东楼-小厅');
  chat.push(message({ scenes: { ops: [{ ...move, followLocations: true }] } }));
  const now = deriveMemory(chat);
  expect(now.state.locationPath).toEqual(['云城','新楼','前厅']);
  expect(now.items[0].location).toBe('云城 › 新楼 › 小厅');
  expect(now.items[1].location).toBe('小厅的柜子里');
  expect(now.npcs[0].location).toBe(now.items[0].location);
  expect(deriveMemory(chat, 1).items[0].location).toBe('东楼-小厅');
});

it('老数据移入已有路径可以合并，删除后同名重建不复活旧边', () => {
  const chat = [message(base), message({ scenes: { reparent: [{ node: hall, newPath: long }] } })];
  const merged = deriveMemory(chat).scenes;
  expect(merged.filter(s => s.name === '长廊')).toHaveLength(1);
  expect(link(merged, foyer, long)).toMatchObject({ rel: '相邻且连通', via: '前厅侧门' });
  chat.push(message({ scenes: { ops: [{ op: 'remove', path: long }, { op: 'add', ...room(long) }] } }));
  expect(link(deriveMemory(chat).scenes, foyer, long)).toBeUndefined();
});

it('物品支持任意连续后缀与常见分隔符，禁止跳层、逆序、模糊挂祖先或跨分支串联', () => {
  const path = ['A', 'B', 'C', 'E', 'F'];
  const add = [room(path), room(['A', 'B', 'C', 'D']), room(['他处','E','F']), room(['他处','C','X']),
    room(['他处','西楼','A-101'])];
  const scenes = deriveMemory([message({ scenes: { add } })]).scenes;
  const idx = buildSceneLocationIndex(scenes);
  const resolve = (loc: string) => resolveSceneLocationId(scenes, loc, idx);
  for (const loc of ['A-B-C-E-F', 'C-E-F', ' B › C › E › F ', 'c/e/f', 'C > E > F', 'C→E→F']) {
    expect(resolve(loc)).toBe(sceneId(path));
  }
  expect(resolve('C-D')).toBe(sceneId(['A', 'B', 'C', 'D']));
  expect(resolve('D')).toBe(resolve('C-D'));
  expect(resolve('西楼 › A-101')).toBe(sceneId(['他处','西楼','A-101']));
  for (const loc of ['F', 'E-F', 'C-F', 'A-E-F', 'F-E-C', 'C-E-X', 'A-B-C-错误', 'C--D']) expect(resolve(loc)).toBe('');
  const f = idx.byId.get(sceneId(path))!;
  expect(itemReachableAtScene(scenes, 'C-E-F', f, '', idx)).toBe(true);
  expect(itemReachableAtScene(scenes, 'C-E', f, '', idx)).toBe(true);
  expect(itemReachableAtScene(scenes, 'C-D', f, '', idx)).toBe(false);
  expect(itemReachableAtScene(scenes, 'E-F', f, '', idx)).toBe(false);
  const legacy = deriveMemory([message(base)]).scenes;
  expect(resolveSceneLocationId(legacy, '云城东楼前厅柜子里')).toBe(sceneId(foyer));
  expect(resolveSceneLocationId(legacy, '前厅的柜子')).toBe(sceneId(foyer));
});

it('按地点分区并去重，近期明确提及才展开远处目标，旅行草稿不切换状态', () => {
  const ctx = useChat([message(base)]);
  const text = inject.buildStateInjectionText();
  expect(text).toContain('云城 › 东楼 › 前厅');
  expect(text).toContain('前厅　位于东楼中央');
  expect(text).toContain('东北侧有小厅');
  expect(text).toContain('仅本地可通往对方');
  expect(text.match(/前厅侧门/g)).toHaveLength(1);
  expect(text).toContain('西侧有西楼 › 书房');
  expect(text).toContain('山城 › 古院：茶室、偏房');
  expect(text).not.toContain('云城 › 东楼 › 长廊');
  expect(text).not.toContain('玻璃天窗');
  expect(text).not.toContain('石阶');
  ctx.chat.push({ ...message({}, '去茶室坐坐'), is_user: true });
  const recent = inject.buildStateInjectionText();
  expect(recent).toContain('玻璃天窗');
  expect(recent).toContain('石阶');
  const draft = inject.buildTravelDraft(memory.scenes.find(s => s.name === '小厅')!);
  expect(draft).toContain('墙上有画');
  expect(memory.state.locationPath).toEqual(foyer);
  apiSettings.injection.scenes = false;
  expect(inject.buildStateInjectionText()).not.toContain('前厅侧门');
  apiSettings.summaryOnlyMode = true;
  expect(inject.buildStateInjectionText()).toBe('');
});

it('每条方位以行首地点为参照，合并同向、相邻及同属性通路而不重复边', () => {
  const current = ['城', '府', '居室'];
  const ctx = useChat([message({ locationPath: current, scenes: { add: [
    { ...room(['城', '府'], '官署'), position: '中央' },
    { ...room(current, '有书案'), position: '东', links: [
      { to: ['水池', '花架'], dir: '东' },
      { to: '花架', rel: '相邻且连通', via: '木廊' },
      { to: '库房', dir: '西北', rel: '相邻' },
    ] },
    { ...room(['城', '府', '庭院']), position: '中央', links: [
      { to: '居室', dir: '东', rel: '相邻且连通', via: '东侧连廊' },
    ] },
    { ...room(['城', '府', '庭院', '井口']), position: '东北' },
    room(['城', '府', '庭院', '水池']),
    room(['城', '府', '庭院', '花架']),
    room(['城', '府', '库房']),
  ] } })]);
  const before = structuredClone(ctx.chat);
  const text = inject.buildStateInjectionText();
  expect(text).toContain('府　位于城中央。官署');
  expect(text).toContain('居室　位于府东侧，东侧有水池、花架，西北侧有库房，西侧有庭院');
  expect(text).toContain('与花架、库房、庭院相邻，经木廊与花架连通，经东侧连廊与庭院连通。有书案');
  expect(text).toContain('### 所在区域与相关地点');
  expect(text).toContain('庭院　位于府中央。');
  expect(text).toContain('井口　位于庭院东北侧。');
  expect(text).not.toContain('方位与通路');
  expect(text.match(/东侧连廊/g)).toHaveLength(1);
  expect(ctx.chat).toEqual(before);
});

it('合并通路只合并同属性，反向显示不改变封闭、条件、秘密或单向含义', () => {
  const current = ['城', '府', '居室'];
  useChat([message({ locationPath: current, scenes: { add: [
    room(current), { ...room(['城', '府', '井口']), links: [
      { to: '居室', dir: '西北', rel: '相邻且连通', way: '单向', condition: '凭牌', via: '石阶', kind: '秘密', closed: true },
    ] },
    { ...room(['城', '府', '木门']), links: [{ to: '居室', rel: '连通' }] },
    { ...room(['城', '府', '窗台']), links: [{ to: '居室', rel: '连通' }] },
    { ...room(['城', '府', '侧门']), links: [{ to: '居室', rel: '连通', way: '反向' }] },
  ] } })]);
  const text = inject.buildStateInjectionText();
  expect(text).toContain('东南侧有井口，与井口相邻');
  expect(text).toContain('与井口之间的通路已封闭（秘密，经石阶，仅对方可通往本地，通行条件：凭牌）');
  expect(text).toContain('与木门、窗台连通');
  expect(text).toContain('与侧门之间有单向通路（仅本地可通往对方）');
  expect(text).not.toContain('与井口连通');
});

it('未知方位只说明归属；远处多级目录并列叶子、压缩独支，名称不重复', () => {
  const current = ['新城', '旅馆', '房间'];
  useChat([message({ locationPath: current, scenes: { add: [
    room(current, '有窗'),
    room(['新城', '旅馆', '大厅']),
    room(['新城', '旅馆', '大厅', '柜台']),
    room(['新城', '旅馆', '大厅', '柜台', '抽屉']),
    room(['旧城', '山庄', '上层', '书房']),
    room(['旧城', '山庄', '上层', '客房']),
    room(['旧城', '山庄', '下层', '书房']),
    room(['旧城', '山庄', '长廊']),
    room(['旧城', '码头']),
    room(['远岛']),
    room(['海港', '旧街', '戏院', '后台']),
  ] } })]);
  const text = inject.buildStateInjectionText();
  expect(text).toContain('旅馆　位于新城内。');
  expect(text).toContain('房间　位于旅馆内。有窗');
  expect(text).not.toContain('位于内');
  const [, directory] = text.split('### 其他已知地点');
  expect(directory).toContain('- 旧城：码头\n  - 山庄：长廊\n    - 上层：书房、客房\n    - 下层：书房');
  expect(directory).toContain('- 大厅 › 柜台：抽屉');
  expect(directory).toContain('- 远岛');
  expect(directory).toContain('- 海港 › 旧街 › 戏院：后台');
  expect(directory.match(/山庄/g)).toHaveLength(1);
  expect(directory).not.toContain('位于');
});

it('其他目录先展示当前顶级区域的各支，不展开描述或注入远支通路', () => {
  const current = ['今城', '北区', '宅邸', '卧室'];
  const scenes = deriveMemory([message({ scenes: { add: [
    room(['旧城', '旧山', '旧屋']),
    room(['今城', '南区', '画馆', '展厅'], '远支说明'),
    room(current),
    room(['另一城', '高楼', '客房']),
    { ...room(['今城', '西区', '观测站']), links: [{ to: '展厅', rel: '连通', via: '远支小径' }] },
  ] } })]).scenes;
  const index = buildSceneLocationIndex(scenes);
  const out = sceneContext(index, index.byId.get(sceneId(current))!, '');
  const directory = out.split('### 其他已知地点')[1];
  expect(directory).toContain('- 今城\n  - 南区 › 画馆：展厅\n  - 西区：观测站\n- 旧城');
  expect(directory.indexOf('旧城')).toBeLessThan(directory.indexOf('另一城'));
  expect(directory.match(/展厅/g)).toHaveLength(1);
  expect(out).not.toContain('远支说明');
  expect(out).not.toContain('远支小径');
  const noLocation = sceneContext(index, null, '').split('### 其他已知地点')[1];
  expect(noLocation.indexOf('旧城')).toBeLessThan(noLocation.indexOf('今城'));
});

it('区域总览只随当前位置生效，替换该区域远处目录并保留当前路径和邻区', () => {
  const region = ['今城', '楼阁'];
  const inner = [...region, '北院'];
  const current = [...inner, '卧室'];
  const outside = ['今城', '旧馆'];
  const ctx = useChat([message({ locationPath: current, scenes: { add: [
    room(current, '有书桌'), room([...region, '南院', '展厅', '藏柜']),
    room([...inner, '庭院', '深井', '井室', '石台']),
    room([...outside, '茶室']), room(['远城', '钟塔']),
  ] } })]);
  expect(appendOpToLatestLeaf({ scenes: { ops: [
    { op: 'update', path: region, overview: { enabled: true, text: '南门接广场。' } },
    { op: 'update', path: inner, overview: { enabled: true, text: '   ' } },
  ] } })).toBe(true);
  const within = inject.buildStateInjectionText();
  expect(within).toContain('今城 › 楼阁 › 北院 › 卧室');
  expect(within).toContain('卧室　位于北院内。有书桌');
  expect(within).toContain('### 楼阁地图总览\n南门接广场。');
  expect(within.indexOf('地图总览')).toBeLessThan(within.indexOf('### 所在区域与相关地点'));
  expect(within).not.toContain('藏柜');
  expect(within).toContain('旧馆：茶室');
  expect(within).toContain('钟塔');
  expect(appendOpToLatestLeaf({ scenes: { ops: [
    { op: 'update', path: inner, overview: { enabled: true, text: '北院总览文字。' } },
  ] } })).toBe(true);
  const nested = inject.buildStateInjectionText();
  expect(nested).toContain('### 北院地图总览\n北院总览文字。');
  expect(nested).not.toContain('南门接广场');
  expect(nested).toContain('藏柜');
  ctx.chat.push(message({ locationPath: outside }, '楼阁一别多年'));
  recomputeDerived();
  const away = inject.buildStateInjectionText();
  expect(away).not.toContain('地图总览');
  expect(away).toContain('藏柜');
});

it('总览重放保留用户文本和开关，拒绝模型写入，草稿只引用公开结构事实', () => {
  const region = ['城', '官署'];
  const gateway = [...region, '东门'];
  const changed = ['城', '新官署'];
  const chat = [message({ scenes: { add: [
    { ...room(region, '自由描述秘密甲'), overview: { enabled: true, text: '手写正文' } },
    room(gateway), room(['城', '广场']), room([...region, '走廊']), room([...region, '花园']),
    { ...room([...region, '石室']), links: [{ to: '东门', rel: '连通', kind: '秘密', via: '秘密乙' }] },
    { ...room([...region, '风井']), links: [{ to: '东门', rel: '连通', kind: '隐蔽', via: '秘密丙' }] },
    { ...room(['城', '高台']), links: [{ to: '东门', rel: '连通', way: '单向', via: '木桥', closed: true, condition: '凭牌' }] },
  ] } }),
  message(finalizeDelta({ scenes: { update: [{ path: region, desc: '更新自由描述秘密甲', overview: { enabled: false, text: '模型改写' } }] } }, [])),
  message({ scenes: { ops: [{ op: 'reparent', node: region, newPath: changed, followLocations: true }] } })];
  const scenes = deriveMemory(JSON.parse(JSON.stringify(chat))).scenes;
  const index = buildSceneLocationIndex(scenes);
  const movedRegion = index.byId.get(sceneId(changed))!;
  expect(movedRegion.overview).toEqual({ enabled: true, text: '手写正文' });
  const draft = buildSceneOverviewDraft(index, movedRegion);
  expect(draft).toContain('东门：与高台之间的通路已封闭（经木桥，仅对方可通往本地，通行条件：凭牌）');
  expect(draft).not.toMatch(/秘密[甲乙丙]|手写正文|模型改写/);
  chat.push(message({ scenes: { ops: [{ op: 'update', path: changed, overview: { enabled: false, text: '手写正文' } }] } }));
  expect(deriveMemory(chat).scenes.find(s => s.id === movedRegion.id)?.overview).toEqual({ enabled: false, text: '手写正文' });
});

it('通路不改变 NPC 在场判定或物品可达性，旧位置数据无需迁移', () => {
  useChat([message({ ...base, npcs: { add: [{ name: '乙', location: '小厅' }] },
    items: { add: [{ name: '相册', location: '东楼-小厅', carried: false, desc: '封面压花' }] } })]);
  expect(classifyNpcPresence(memory.npcs[0], memory.scenes, '前厅', foyer)).toBe('nearby');
  expect(inject.buildStateInjectionText()).not.toContain('封面压花');
  expect(inject.buildTravelDraft(memory.scenes.find(s => s.name === '小厅')!)).toContain('封面压花');
});

it('内置、已保存的旧模板和批量提示词都能看到关系和单端填写协议', () => {
  const args = { user: '甲', char: '乙', time: '', location: '前厅', protagonist: {}, sceneFocus: null,
    lifeDetails: [], items: [], itemLog: [], scenes: deriveMemory([message(base)]).scenes, npcs: [], openPlans: [], resolvedPlans: [],
    history: '', content: '交谈', hasTimeTags: false, varsState: {}, varsMeaning: '', varsRule: '' };
  apiSettings.prompts.summary = '';
  const normal = buildSummaryPrompt(args);
  apiSettings.prompts.summary = '旧模板 {{content}}';
  for (const prompt of [normal, buildSummaryPrompt(args), buildBatchSummaryPrompt({ ...args, floorCount: 2 })]) {
    expect(prompt.system).toContain('【空间关系增量】');
    expect(prompt.system).toContain('中央');
    expect(prompt.user.match(/前厅侧门/g)).toHaveLength(1);
    expect(prompt.user).toContain('前厅（中央）');
  }
});

it('带数据创建新聊天后仍可反向查看并保留空间信息', async () => {
  apiSettings.keepRecent = 1;
  const seeded = structuredClone(base);
  seeded.scenes!.add![0].overview = { enabled: true, text: '随档总览' };
  const source = useChat([message(seeded), message(), message()]);
  const target = { ...source, chat: [] as STMessage[], chatMetadata: {}, getCurrentChatId: () => 'other' };
  vi.spyOn(context, 'getDoNewChat').mockResolvedValue(async () => { vi.mocked(context.getContext).mockReturnValue(target); });
  vi.spyOn(inject, 'refreshInjection').mockImplementation(() => {});
  expect(await createNewChatWithCarryover()).toBe(true);
  const scenes = deriveMemory(target.chat).scenes;
  expect(link(scenes, hall, foyer)).toMatchObject({ way: '反向', dir: '西南', kind: '秘密' });
  expect(scenes.find(s => s.name === '前厅')).toMatchObject({ position: '中央', overview: { enabled: true, text: '随档总览' } });
});

it('大目录中查询连续路径只查看同名末端候选，地图不按每条边重复遍历全表', () => {
  const add: SceneDelta[] = Array.from({ length: 1200 }, (_, i) => ({
    path: ['城', '楼' + i, '书房'], desc: '客房', links: [{ to: '楼' + i, rel: '连通' }],
  }));
  const scenes = deriveMemory([message({ scenes: { add } })]).scenes;
  const index = buildSceneLocationIndex(scenes);
  const scan = vi.spyOn(index.byName, 'values');
  const get = vi.spyOn(index.byId, 'get');
  expect(resolveSceneLocationId(scenes, '楼935-书房', index)).toBe('scene:城/楼935/书房');
  expect(scan).not.toHaveBeenCalled();
  const out = sceneContext(index, index.byId.get('scene:城/楼935/书房')!, '去楼937');
  expect(out).toContain('楼935');
  expect(out.match(/与[^，。\n]+连通/g)).toHaveLength(2);
  expect(out).toContain('楼937　位于城内，与楼937 › 书房连通');
  expect(get.mock.calls.length).toBeLessThan(scenes.length * 8);
});
