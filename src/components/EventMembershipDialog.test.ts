import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import * as Vue from 'vue';
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from 'vue';
import { readFileSync } from 'node:fs';
import { parse, compileScript, compileTemplate } from 'vue/compiler-sfc';
const state = vi.hoisted(() => ({ commit: vi.fn(), closeBook: vi.fn() }));
vi.mock('@/state/ui', () => ({ closeBook: state.closeBook }));
vi.mock('@/mnemosyne/event-membership-ui', async () => {
  const { shallowRef, reactive } = await import('vue');
  const membershipSession = shallowRef<any>(null), membershipSelected = shallowRef(new Set<string>()), membershipPicking = shallowRef(false);
  return { membershipSession, membershipSelected, membershipPicking, membershipUi: reactive({ saving: false, error: '' }),
    closeMemberships: () => { membershipSession.value = null; membershipPicking.value = false; },
    toggleMembershipRow: (id: string) => { const next = new Set(membershipSelected.value); next.has(id) ? next.delete(id) : next.add(id); membershipSelected.value = next; },
    commitMembershipSelection: state.commit };
});
vi.mock('./ModalMask.vue', () => ({ default: defineComponent({ props: ['open'], setup: (p, { slots }) => () => p.open ? h('section', slots.default?.()) : null }) }));
import Panel from './EventMembershipDialog.vue';
import { membershipSession, membershipSelected, membershipPicking } from '@/mnemosyne/event-membership-ui';
const descriptor = parse(readFileSync(new URL('./EventMembershipDialog.vue', import.meta.url), 'utf8')).descriptor;
const bindings = compileScript(descriptor, { id: 'membership-test' }).bindings;
const template = compileTemplate({ source: descriptor.template!.content, filename: 'EventMembershipDialog.vue', id: 'membership-test', compilerOptions: { bindingMetadata: bindings } }).code;
const renderCode = template.replace(/import \{([^}]+)\} from "vue"/g, (_, names) => `const {${names.replace(/ as /g, ': ')}} = Vue`).replace('export function render', 'return function render');
(Panel as any).render = new Function('Vue', renderCode)({ ...Vue, vModelText: {} });
interface Node { type: string; text: string; props: Record<string, any>; children: Node[]; parent?: Node; focus: () => void; isConnected: boolean; getRootNode: () => any; querySelectorAll: () => Node[] }
let active: Node | null = null;
const nodes = (root: Node): Node[] => [root, ...root.children.flatMap(nodes)];
const content = (node: Node): string => node.text + node.children.map(content).join('');
const make = (type: string, text = ''): Node => {
  const node: Node = { type, text, props: {}, children: [], isConnected: true, focus: () => { active = node; },
    getRootNode: () => ({ activeElement: active }), querySelectorAll: () => nodes(node).filter(n => ['button', 'input', 'textarea'].includes(n.type) && !n.props.disabled) };
  return Vue.markRaw(node);
};
const renderer = createRenderer<Node, Node>({ createElement: type => make(type), createText: text => make('text', text), createComment: text => make('comment', text),
  setText: (node, text) => { node.text = text; }, setElementText: (node, text) => { node.text = text; node.children = []; }, patchProp: (node, key, _, value) => { node.props[key] = value; },
  insert: (node, parent, anchor) => { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); node.parent = parent; const i = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(i < 0 ? parent.children.length : i, 0, node); },
  remove: node => { node.isConnected = false; const p = node.parent; if (p) p.children.splice(p.children.indexOf(node), 1); }, parentNode: node => node.parent ?? null,
  nextSibling: node => { const siblings = node.parent?.children ?? []; return siblings[siblings.indexOf(node) + 1] ?? null; } });
const findButton = (root: Node, label: string) => nodes(root).find(n => n.type === 'button' && content(n) === label)!;
const field = (root: Node, label: string) => nodes(root).find(n => n.type === 'input' && n.props['aria-label'] === label)!;
async function flush() { await nextTick(); await nextTick(); }
function session(mode: 'single' | 'bulk' = 'bulk') { return { mode, floor: mode === 'single' ? 1 : undefined, target: 'event-0', view: { refs: Array(200).fill({}) },
  rows: Array.from({ length: mode === 'single' ? 1 : 55 }, (_, i) => ({ id: `m-${i}`, hostId: `leaf-${i}`, floor: i * 2 + 1, text: i % 3 ? '调查合成摘要' : '灯会合成摘要', time: '', valid: true })),
  cards: Array.from({ length: 25 }, (_, i) => ({ chain: { id: `event-${i}` }, meta: { title: `事件 ${i}` }, members: i === 0 ? [{ memory: 'm-0' }] : [] })) } as any; }
function mount() { const root = make('root'), app = renderer.createApp(Panel); app.provide(ssrContextKey, {}); app.mount(root); return { root, app }; }
beforeEach(() => { membershipSession.value = null; membershipPicking.value = false; membershipSelected.value = new Set(); active = null; state.commit.mockReset(); });
afterEach(() => { membershipSession.value = null; vi.restoreAllMocks(); });
test('rendered bulk picker mounts only 20 rows, retains selection across row/chain pages and filters', async () => {
  const { root, app } = mount(); membershipSession.value = session(); await flush();
  const rows = () => nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox');
  expect(rows()).toHaveLength(20);
  findButton(root, '选择本页').props.onClick(); await flush(); expect(membershipSelected.value.size).toBe(20);
  findButton(root, '下一页摘要').props.onClick(); await flush(); rows()[0].props.onChange(); await flush();
  expect(membershipSelected.value.size).toBe(21);
  field(root, '楼层范围').props['onUpdate:modelValue']('1-9,21'); field(root, '摘要关键词').props['onUpdate:modelValue']('灯会'); await flush();
  expect(rows()).toHaveLength(2); expect(membershipSelected.value.size).toBe(21);
  findButton(root, '清空选择').props.onClick(); findButton(root, '选择全部筛选结果').props.onClick(); await flush(); expect(membershipSelected.value.size).toBe(2);
  findButton(root, '下一页事件链').props.onClick(); await flush();
  const form = nodes(root).find(n => n.type === 'form')!; await form.props.onSubmit({ preventDefault() {} });
  expect(state.commit).toHaveBeenCalledWith(expect.objectContaining({ mode: 'add', eventIds: ['event-0'], memories: ['m-0', 'm-3'] }));
  app.unmount();
});
test('chat-card pick return refocuses the remounted form, retains filters and restores Escape/Tab handling', async () => {
  const { root, app } = mount(); membershipSession.value = session(); await flush();
  field(root, '楼层范围').props['onUpdate:modelValue']('1-9'); findButton(root, '选择本页').props.onClick(); await flush();
  const chosen = [...membershipSelected.value];
  findButton(root, '从聊天摘要卡勾选').props.onClick(); await flush(); expect(nodes(root).some(n => n.type === 'form')).toBe(false);
  findButton(root, '选择目标链').props.onClick(); await flush();
  const form = nodes(root).find(n => n.type === 'form')!; expect(active).toBe(form); expect([...membershipSelected.value]).toEqual(chosen);
  expect(nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox')).toHaveLength(5);
  const preventDefault = vi.fn(), stopPropagation = vi.fn(); form.props.onKeydown({ key: 'Tab', preventDefault, stopPropagation });
  expect(preventDefault).toHaveBeenCalled(); expect(active?.type).toBe('button');
  form.props.onKeydown({ key: 'Escape', preventDefault, stopPropagation }); await flush(); expect(membershipSession.value).toBeNull();
  app.unmount();
});
test('single-card create/remove stays a draft until save; popup contains no immediate AI action', async () => {
  const { root, app } = mount(); membershipSession.value = session('single'); await flush();
  expect(content(root)).not.toContain('灯会合成摘要');
  expect(nodes(root).find(n => n.type === 'form')!.props.class).toContain('mn-membership-single');
  expect(nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox')).toHaveLength(20);
  expect(content(root)).not.toContain('立即更新'); expect(content(root)).not.toContain('确认调用');
  nodes(root).find(n => n.type === 'input' && n.props.type === 'checkbox')!.props.onChange(); await flush();
  findButton(root, '新建事件链').props.onClick(); await flush(); field(root, '新事件链名称').props['onUpdate:modelValue']('新建测试'); await flush();
  expect(content(root)).toContain('新增 1 条关联'); expect(content(root)).toContain('移除 1 条关联'); expect(state.commit).not.toHaveBeenCalled();
  findButton(root, '取消').props.onClick(); await flush(); expect(state.commit).not.toHaveBeenCalled(); app.unmount();
});

test('single-card filters retain selection and close/reopen resets unsaved changes', async () => {
  const { root, app } = mount(); membershipSession.value = session('single'); await flush();
  nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox')[1].props.onChange(); await flush();
  field(root, '查找事件链').props['onUpdate:modelValue']('事件 24'); await flush();
  expect(nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox')).toHaveLength(1);
  const form = nodes(root).find(n => n.type === 'form')!;
  await form.props.onSubmit({ preventDefault() {} });
  expect(state.commit).toHaveBeenCalledWith(expect.objectContaining({ mode: 'replace', eventIds: ['event-0', 'event-1'], memories: ['m-0'] }));
  findButton(root, '取消').props.onClick(); await flush();
  membershipSession.value = session('single'); await flush();
  expect(nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox')).toHaveLength(20);
  expect(nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox' && n.props.checked)).toHaveLength(1);
  app.unmount();
});

test('picker normalizes captured summary and chain text once, and invalidates on a new session', async () => {
  const { root, app } = mount();
  const data = session(); membershipSession.value = data; await flush();
  const normalize = vi.spyOn(String.prototype, 'toLocaleLowerCase');
  const isSource = (value: unknown) => String(value).includes('合成摘要') || /^事件 \d+$/.test(String(value));
  try {
    field(root, '摘要关键词').props['onUpdate:modelValue']('灯'); await flush();
    expect(normalize.mock.contexts.filter(value => String(value).includes('合成摘要'))).toHaveLength(55);
    normalize.mockClear(); field(root, '摘要关键词').props['onUpdate:modelValue']('灯会'); await flush();
    expect(normalize.mock.contexts.filter(isSource)).toHaveLength(0);
    field(root, '查找事件链').props['onUpdate:modelValue']('事件'); await flush();
    expect(normalize.mock.contexts.filter(value => /^事件 \d+$/.test(String(value)))).toHaveLength(25);
    normalize.mockClear(); field(root, '查找事件链').props['onUpdate:modelValue']('事件 2'); await flush();
    expect(normalize.mock.contexts.filter(value => /^事件 \d+$/.test(String(value)) && String(value) !== '事件 2')).toHaveLength(0);
    membershipSession.value = session(); await flush(); normalize.mockClear();
    field(root, '摘要关键词').props['onUpdate:modelValue']('调查'); await flush();
    expect(normalize.mock.contexts.filter(value => String(value).includes('合成摘要'))).toHaveLength(55);
  } finally { app.unmount(); }
});

test('status filters reset pagination, preserve hidden selections and reset on reopen', async () => {
  const { root, app } = mount();
  const data = session('single');
  data.cards[0].meta.status = 'resolved';
  data.cards[1].meta.status = 'dormant';
  membershipSession.value = data; await flush();
  const choices = () => nodes(root).filter(n => n.type === 'input' && n.props.type === 'checkbox');
  expect(findButton(root, '未完结').props['aria-pressed']).toBe(true);
  expect(choices()).toHaveLength(20);
  choices()[0].props.onChange(); await flush(); // dormant event-1
  findButton(root, '下一页事件链').props.onClick(); await flush();
  expect(choices()).toHaveLength(4);
  findButton(root, '已结束').props.onClick(); await flush();
  expect(choices()).toHaveLength(1);
  expect(choices()[0].props.checked).toBe(true);
  field(root, '查找事件链').props['onUpdate:modelValue']('不存在'); await flush();
  expect(choices()).toHaveLength(0);
  field(root, '查找事件链').props['onUpdate:modelValue'](''); await flush();
  await nodes(root).find(n => n.type === 'form')!.props.onSubmit({ preventDefault() {} });
  expect(state.commit).toHaveBeenCalledWith(expect.objectContaining({ eventIds: ['event-0', 'event-1'] }));
  choices()[0].props.onChange(); await flush();
  findButton(root, '未完结').props.onClick(); await flush();
  expect(choices()).toHaveLength(20);
  await nodes(root).find(n => n.type === 'form')!.props.onSubmit({ preventDefault() {} });
  expect(state.commit).toHaveBeenLastCalledWith(expect.objectContaining({ eventIds: ['event-1'] }));
  findButton(root, '已结束').props.onClick(); await flush();
  findButton(root, '取消').props.onClick(); await flush();
  membershipSession.value = data; await flush();
  expect(findButton(root, '未完结').props['aria-pressed']).toBe(true);
  app.unmount();
});

async function manager() {
  const { root, app } = mount(), data = session();
  data.mode = 'manage';
  data.cards[0].members = data.rows.slice(0, 29).map((row:any) => ({ memory: row.id }));
  data.cards[1].members = [{ memory:'m-0' },{ memory:'m-31' }];
  data.cards[2].members = [{ memory:'m-31' },{ memory:'m-32' }];
  membershipSession.value = data; await flush();
  const inputs = (type = 'checkbox') => nodes(root).filter(n => n.type === 'input' && n.props.type === type);
  const click = async (label:string) => { findButton(root,label).props.onClick(); await flush(); };
  const submit = async () => { await nodes(root).find(n => n.type === 'form')!.props.onSubmit({ preventDefault() {} }); await flush(); };
  return { root, app, inputs, click, submit };
}
test('split scopes selection to this chain, keeps picks across pages and requires confirmation', async () => {
  const { root, app, inputs, click, submit } = await manager();
  expect(inputs()).toHaveLength(20);expect(content(root)).toContain('匹配 29 条逐楼摘要');
  expect(findButton(root,'从聊天摘要卡勾选')).toBeUndefined();
  inputs()[0].props.onChange(); await click('下一页摘要');
  expect(inputs()).toHaveLength(9);inputs()[0].props.onChange();
  field(root,'摘要关键词').props['onUpdate:modelValue']('调查');await flush();
  field(root,'新事件链名称').props['onUpdate:modelValue'](' 新链 ');await flush();
  await submit();expect(state.commit).not.toHaveBeenCalled();
  expect(content(root)).toContain('移除 2 条关联');expect(content(root)).toContain('新链');
  expect(content(root)).toContain('所选楼层 · #1、#41');
  await click('返回调整');expect(inputs().filter(n => n.props.checked)).toHaveLength(1);
  await submit();await submit();
  expect(state.commit).toHaveBeenCalledWith({mode:'split',sourceIds:['event-0'],eventIds:[],newTitle:'新链',memories:['m-0','m-20']});
  app.unmount();
});
test('move and copy exclude the source and preserve checked rows, with duplicate-aware previews', async () => {
  const { root, app, inputs, click, submit } = await manager();
  await click('移动');inputs()[0].props.onChange();inputs()[1].props.onChange();inputs('radio')[0].props.onChange();await flush();
  expect(content(root)).toContain('目标链 · 事件 1');
  expect(content(root)).toMatch(/新增 1 条关联.*已在链中 1 条.*移除 2 条关联/);
  await click('复制');expect(content(root)).toContain('移除 0 条关联');
  await submit();await submit();
  expect(state.commit).toHaveBeenCalledWith({mode:'copy',memories:['m-0','m-1'],sourceIds:['event-0'],eventIds:['event-1']});
  await click('返回调整');await click('移动');await submit();await submit();
  expect(state.commit).toHaveBeenLastCalledWith(expect.objectContaining({mode:'move',memories:['m-0','m-1'],eventIds:['event-1']}));
  await click('返回调整');await click('解除关联');await submit();await submit();
  expect(state.commit).toHaveBeenLastCalledWith({mode:'unlink',memories:['m-0','m-1'],sourceIds:['event-0'],eventIds:[]});
  app.unmount();
});
test('merge previews all chosen source chains and counts unique summaries separately from removed links', async () => {
  const { root, app, inputs, click, submit } = await manager();
  await click('合并其他链');expect(inputs()[2].props.disabled).toBe(true);
  inputs()[0].props.onChange();inputs()[1].props.onChange();await flush();
  await submit();expect(content(root)).toContain('合并后将删除的来源链 · 事件 1、事件 2');
  expect(content(root)).toMatch(/已选 3 条摘要.*新增 2 条关联.*已在链中 1 条.*移除 4 条关联/);
  await submit();expect(state.commit).not.toHaveBeenCalled();
  expect(findButton(root,'确认合并并删除来源链').props.disabled).toBe(true);
  inputs()[0].props.onChange();await click('返回调整');await submit();
  expect(inputs()[0].props.checked).toBe(false);
  inputs()[0].props.onChange();await flush();await submit();
  expect(state.commit).toHaveBeenCalledWith({mode:'merge', sourceIds:['event-1','event-2'],eventIds:['event-0'],memories:['m-0','m-31','m-32']});
  app.unmount();
});
