import { afterEach, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from 'vue';
import { readFileSync } from 'node:fs';
import { parse as parseSfc, compileScript, compileTemplate } from 'vue/compiler-sfc';
vi.mock('./ModalMask.vue', () => ({ default: defineComponent({ props: ['open'], setup: (p, { slots }) => () => p.open ? h('section', slots.default?.()) : null }) }));
import Panel from './FloorFilterDialog.vue';
// Node's Vite transform supplies SSR setup; compile the same template for our in-memory renderer.
const descriptor = parseSfc(readFileSync(new URL('./FloorFilterDialog.vue', import.meta.url), 'utf8')).descriptor;
const bindings = compileScript(descriptor, { id: 'filter-test' }).bindings;
const template = compileTemplate({ source: descriptor.template!.content, filename: 'FloorFilterDialog.vue', id: 'filter-test', compilerOptions: { bindingMetadata: bindings } }).code;
const renderCode = template.replace(/import \{([^}]+)\} from "vue"/g, (_, names) => `const {${names.replace(/ as /g, ': ')}} = Vue`)
  .replace('export function render', 'return function render');
(Panel as any).render = new Function('Vue', renderCode)({ ...Vue, vModelText: {} });

interface Node { focus(): void; type: string; text: string; props: Record<string, any>; children: Node[]; parent?: Node }
const make = (type: string, text = ''): Node => ({ type, text, props: {}, children: [], focus: () => {} });
const renderer = createRenderer<Node, Node>({
  createElement: type => make(type), createText: text => make('text', text), createComment: text => make('comment', text),
  setText: (node, text) => { node.text = text; }, setElementText: (node, text) => { node.text = text; node.children = []; },
  patchProp: (node, key, _, value) => { node.props[key] = value; },
  insert: (node, parent, anchor) => { if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1); node.parent = parent; const i = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(i < 0 ? parent.children.length : i, 0, node); },
  remove: node => { const p = node.parent; if (p) p.children.splice(p.children.indexOf(node), 1); },
  parentNode: node => node.parent ?? null, nextSibling: node => { const siblings = node.parent?.children ?? []; return siblings[siblings.indexOf(node) + 1] ?? null; },
});
const nodes = (root: Node): Node[] => [root, ...root.children.flatMap(nodes)];
const text = (root: Node): string => root.text + root.children.map(text).join('');
function mount() { const root = make('root'), app = renderer.createApp(Panel); app.provide(ssrContextKey, {}); app.mount(root); return { root, app }; }
const button = (root: Node, label: string) => nodes(root).find(n => n.type === 'button' && text(n).includes(label))!;
import { createReport, filterDialog, requestFilter, resetFilter, type FilterRow } from '@/memory/floor-filter';
import * as senders from '@/api/taskSender';

afterEach(() => { resetFilter(); vi.restoreAllMocks(); });
async function open(trial = false) {
  const report = createReport('test', 3, trial, '合成摘要渠道');
  const rows = (kind: FilterRow['kind'], prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind, id: prefix + (i + 1), key: prefix + i, name: kind + (i + 1), hint: '线索' + (i + 1),
    }));
  report.rows = [...rows('人物', 'P', 80), ...rows('物品', 'I', 120), ...rows('地点', 'L', 150)];
  let finish!: (raw: string) => void;
  const send = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
  vi.spyOn(senders, 'resolveFilterSender').mockReturnValue({ send, label: '合成筛选渠道' });
  const guard = vi.fn();
  const { root, app } = mount();
  const run = requestFilter(report, [{ role: 'user', content: '合成测试' }], false, guard);
  await nextTick();
  expect(nodes(root).some(n => n.type === 'section')).toBe(false);
  finish('{"人物":["P1"],"物品":["I2"],"地点":["L1"]}');
  for (let i = 0; i < 12 && report.stage !== '待确认'; i++) await Promise.resolve();
  await nextTick();
  expect(nodes(root).filter(n => n.props.role === 'dialog')).toHaveLength(1);
  return { root, app, run, report, send, guard };
}
it('350 条仅渲染前 40，别名搜索、取消、补选和恢复推荐均在本地完成', async () => {
  const { root, app, run, report, send, guard } = await open();
  try {
    const checks = () => nodes(root).filter(n => n.props.role === 'checkbox');
    const click = async (label: string) => { button(root, label).props.onClick(); await nextTick(); };
    expect(checks()).toHaveLength(40);
    expect(text(root)).toContain('350 条');
    expect(text(root)).toContain('模型选中 3 · 当前 3');
    await click('人物1 ×');
    expect(text(root)).toContain('当前 2');
    await click('恢复推荐');
    await click('人物1 ×');
    await click('人物');
    nodes(root).find(n => n.type === 'input')!.props['onUpdate:modelValue']('线索79');
    await nextTick();
    expect(checks()).toHaveLength(1);
    expect(text(checks()[0])).toContain('人物79');
    checks()[0].props.onClick();
    await nextTick();
    expect(text(root)).toContain('人物79 ×');
    expect(guard).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
    await click('确认并发送摘要');
    await run;
    expect(report.selected).toEqual(new Set(['P79','I2','L1']));
    expect(report.suggested).toEqual(new Set(['P1','I2','L1']));
    expect(guard).toHaveBeenCalledOnce();
    expect(filterDialog.value).toBeNull();
    report.stage = '完成';
    filterDialog.value = report;
    await nextTick();
    expect(text(root)).toContain('已取消 人物1');
    expect(text(root)).toContain('人物79（补选）');
    expect(checks()).toHaveLength(0);
    await click('关闭');
    expect(filterDialog.value).toBeNull();
  } finally { app.unmount(); }
});
it('试跑明确不写档，取消退出等待，不触发第二步', async () => {
  const { root, app, run, guard } = await open(true);
  try {
    expect(text(root)).toContain('不写入');
    expect(button(root, '确认试跑')).toBeTruthy();
    button(root, '取消本次').props.onClick();
    await expect(run).rejects.toThrow('未发送第二步');
    expect(guard).not.toHaveBeenCalled();
    expect(filterDialog.value).toBeNull();
  } finally { app.unmount(); }
});
