import { beforeEach, expect, it, vi } from 'vitest';
import * as Vue from 'vue';
import { createRenderer, defineComponent, h, nextTick, ssrContextKey } from 'vue';
import { readFileSync } from 'node:fs';
import { parse as parseSfc, compileScript, compileTemplate } from 'vue/compiler-sfc';
import { extractJsonObject } from '@/memory/json';
import * as senders from '@/api/taskSender';
import { createReport, filterDialog, requestFilter, resetFilter } from '@/memory/floor-filter';
import { requestSummaryResponse, summaryResponses, summaryResponseUi } from '@/memory/summary-response';
const mocks = vi.hoisted(() => ({ recover: vi.fn(), scope: 'chat-a' }));
vi.mock('@/memory/engine', () => ({ recoverSummaryResponse: mocks.recover, engineState: { running: false } }));
vi.mock('@/mnemosyne/bridge', async () => ({ hostScope: () => mocks.scope, dailyState: (await import('vue')).reactive({ generation: 0 }) }));
vi.mock('@/memory/store', () => ({ derivedMeta: { rev: 0 } }));
vi.mock('./ModalMask.vue', () => ({ default: defineComponent({ props: ['open'], setup: (p, { slots }) => () => p.open ? h('section', slots.default?.()) : null }) }));
vi.mock('./TableTextField.vue', () => ({ default: defineComponent({ props: ['modelValue', 'disabled'], emits: ['update:modelValue'], setup: (p, { emit }) => () => h('textarea', { value: p.modelValue, disabled: p.disabled, onInput: (e: any) => emit('update:modelValue', e.target.value) }) }) }));
import Panel from './SummaryResponsePanel.vue';
import { dailyState } from '@/mnemosyne/bridge';
// Node's Vite transform supplies SSR setup; compile the same template for our in-memory renderer.
const descriptor = parseSfc(readFileSync(new URL('./SummaryResponsePanel.vue', import.meta.url), 'utf8')).descriptor;
const bindings = compileScript(descriptor, { id: 'response-test' }).bindings;
const template = compileTemplate({ source: descriptor.template!.content, filename: 'SummaryResponsePanel.vue', id: 'response-test', compilerOptions: { bindingMetadata: bindings } }).code;
const renderCode = template.replace(/import \{([^}]+)\} from "vue"/g, (_, names) => `const {${names.replace(/ as /g, ': ')}} = Vue`)
  .replace('export function render', 'return function render');
(Panel as any).render = new Function('Vue', renderCode)(Vue);

interface Node { type: string; text: string; props: Record<string, any>; children: Node[]; parent?: Node }
const make = (type: string, text = ''): Node => ({ type, text, props: {}, children: [] });
const renderer = createRenderer<Node, Node>({
  createElement: type => make(type), createText: text => make('text', text), createComment: text => make('comment', text),
  setText: (node, text) => { node.text = text; }, setElementText: (node, text) => { node.text = text; node.children = []; },
  patchProp: (node, key, _, value) => { node.props[key] = value; },
  insert: (node, parent, anchor) => { node.parent = parent; const i = anchor ? parent.children.indexOf(anchor) : -1; parent.children.splice(i < 0 ? parent.children.length : i, 0, node); },
  remove: node => { const p = node.parent; if (p) p.children.splice(p.children.indexOf(node), 1); },
  parentNode: node => node.parent ?? null, nextSibling: node => { const siblings = node.parent?.children ?? []; return siblings[siblings.indexOf(node) + 1] ?? null; },
});
const nodes = (root: Node): Node[] => [root, ...root.children.flatMap(nodes)];
const text = (root: Node): string => root.text + root.children.map(text).join('');
function mount() { const root = make('root'), app = renderer.createApp(Panel); app.provide(ssrContextKey, {}); app.mount(root); return { root, app }; }
const button = (root: Node, label: string) => nodes(root).find(n => n.type === 'button' && text(n).includes(label))!;
async function failed() {
  await requestSummaryResponse({ scope: 'chat-a', title: '单楼 #1', retries: 0, send: async () => 'bad', messages: [],
    parse: JSON.parse, apply: async () => {}, guard: () => {} }).catch(() => {});
}
beforeEach(() => { summaryResponses.splice(0); summaryResponseUi.selectedId = 0; mocks.scope = 'chat-a'; mocks.recover.mockReset(); });
it('摘要页仅在当前聊天提供后台筛选取消入口，取消后保留用量记录', async () => {
  const sender = vi.spyOn(senders, 'resolveFilterSender').mockReturnValue({
    label: '合成筛选渠道', send: () => new Promise<string>(() => {}),
  });
  const { root, app } = mount();
  try {
    const report = createReport('chat-a', 3, false, '合成摘要渠道');
    const run = requestFilter(report, [], false, vi.fn());
    await nextTick();
    expect(text(root)).toContain('#3 后台筛选中');
    expect(filterDialog.value).toBeNull();
    mocks.scope = 'chat-b'; dailyState.generation++; await nextTick();
    expect(button(root, '取消本次')).toBeUndefined();
    mocks.scope = 'chat-a'; dailyState.generation++; await nextTick();
    button(root, '取消本次').props.onClick();
    await expect(run).rejects.toThrow('未发送第二步');
    await nextTick();
    expect(button(root, '取消本次')).toBeUndefined();
    expect(text(root)).toContain('已取消 · 查看用量');
  } finally { app.unmount(); resetFilter(); sender.mockRestore(); }
});
it('渲染失败原文，编辑关闭后重开保留草稿；确认不会触发重复处理', async () => {
  await failed(); const { root, app } = mount();
  button(root, '查看').props.onClick(); await nextTick();
  const field = nodes(root).find(n => n.type === 'textarea')!;
  field.props.onInput({ target: { value: '{"summary":"修复"}' } }); await nextTick();
  button(root, '关闭').props.onClick(); await nextTick();
  expect(nodes(root).some(n => n.type === 'form')).toBe(false);
  button(root, '查看').props.onClick(); await nextTick();
  expect(nodes(root).find(n => n.type === 'textarea')!.props.value).toBe('{"summary":"修复"}');
  let done!: () => void;
  mocks.recover.mockImplementation(() => new Promise<void>(resolve => { done = resolve; }));
  const form = nodes(root).find(n => n.type === 'form')!;
  const event = { preventDefault() {} };
  form.props.onSubmit(event); form.props.onSubmit(event); await nextTick();
  expect(mocks.recover).toHaveBeenCalledOnce();
  expect(button(root, '关闭').props.disabled).toBe(true);
  done(); await nextTick(); await nextTick();
  app.unmount();
});
it('组件卸载重开仍有失败记录和草稿；换聊天关闭旧弹窗并隔离记录', async () => {
  await failed(); summaryResponses[0].attempts[0].draft = '{"summary":"保留"}';
  const first = mount(); first.app.unmount();
  const { root, app } = mount();
  button(root, '查看').props.onClick(); await nextTick();
  expect(nodes(root).find(n => n.type === 'textarea')!.props.value).toContain('保留');
  mocks.scope = 'chat-b'; dailyState.generation++; await nextTick();
  expect(text(root)).not.toContain('单楼 #1');
  expect(nodes(root).some(n => n.type === 'form')).toBe(false);
  app.unmount();
});
it('已应用返回只读，API 无正文不显示复用按钮', async () => {
  await failed(); summaryResponses[0].applied = true;
  const { root, app } = mount(); button(root, '查看').props.onClick(); await nextTick();
  expect(nodes(root).find(n => n.type === 'textarea')!.props.disabled).toBe(true);
  expect(button(root, '确认应用')).toBeUndefined(); app.unmount();
  summaryResponses[0].applied = false; summaryResponses[0].attempts[0].raw = null;
  const second = mount(); button(second.root, '查看').props.onClick(); await nextTick();
  expect(button(second.root, '确认应用')).toBeUndefined();
  expect(text(second.root)).toContain('未提供正文'); second.app.unmount();
});

it('全局弹窗可自动显示手动总结成功返回，关闭不提交，历史入口仍可重开', async () => {
  await requestSummaryResponse({ scope: 'chat-a', title: '手动 L1 总结', retries: 0, preview: true,
    send: async () => '{"summary":"待确认"}', messages: [], parse: JSON.parse, apply: vi.fn(), guard: () => {} });
  const root = make('root'), app = renderer.createApp(Panel, { dialogOnly: true });
  app.provide(ssrContextKey, {}); app.mount(root); await nextTick();
  expect(nodes(root).find(n => n.type === 'textarea')!.props.value).toContain('待确认');
  expect(button(root, '确认应用').props.disabled).toBe(false);
  button(root, '关闭').props.onClick(); await nextTick();
  expect(mocks.recover).not.toHaveBeenCalled();
  expect(summaryResponses[0].applied).toBe(false);
  app.unmount();
  const history = mount(); button(history.root, '查看').props.onClick(); await nextTick();
  expect(nodes(history.root).some(n => n.type === 'form')).toBe(true); history.app.unmount();
});

it('总结重试取得正文后，空草稿可恢复原文或重新打开复用', async () => {
  const raw = '<thinking>核对来源</thinking>\n{"summary":"待确认的总结"}';
  const send = vi.fn().mockRejectedValueOnce(new Error('副 API 返回空内容')).mockResolvedValueOnce(raw);
  await requestSummaryResponse({ scope: 'chat-a', title: '手动 L1 总结', retries: 1, preview: true,
    messages: [], send, parse: (body) => {
      const result = extractJsonObject(body);
      if (!result) throw new Error(body.trim() ? '无法解析 JSON' : '总结失败:AI空回');
      return result;
    }, apply: vi.fn(), guard: () => {} });
  const { root, app } = mount();
  const field = () => nodes(root).find(n => n.type === 'textarea')!;
  const status = () => nodes(root).find(n => n.props.role === 'status')!.text;
  expect(field().props.value).toBe(raw);

  field().props.onInput({ target: { value: '' } }); await nextTick();
  expect(status()).toBe('待应用 JSON 为空');
  expect(nodes(root).find(n => n.type === 'pre')!.text).toBe(raw);
  expect(button(root, '确认应用').props.disabled).toBe(true);
  button(root, '恢复 AI 原文').props.onClick(); await nextTick();
  expect(field().props.value).toBe(raw);
  expect(button(root, '确认应用').props.disabled).toBe(false);

  field().props.onInput({ target: { value: '  ' } }); await nextTick();
  button(root, '关闭').props.onClick(); await nextTick();
  button(root, '第 2 次').props.onClick(); await nextTick();
  expect(field().props.value).toBe(raw);
  expect(status()).toContain('格式通过');
  expect(send).toHaveBeenCalledTimes(2);
  expect(mocks.recover).not.toHaveBeenCalled();
  app.unmount();
});

it('聊天界面收到自动高层时保留正在编辑的草稿，关闭当前弹窗后接着审核', async () => {
  const root = make('root'), app = renderer.createApp(Panel, { dialogOnly: true });
  app.provide(ssrContextKey, {}); app.mount(root);
  const options = { scope: 'chat-a', retries: 0, preview: true, messages: [], parse: JSON.parse,
    send: async () => '{"summary":"原稿"}', apply: vi.fn(), guard: () => {} };
  await requestSummaryResponse({ ...options, title: '手动 L1 总结' });
  await nextTick();
  nodes(root).find(n => n.type === 'textarea')!.props.onInput({ target: { value: '{"summary":"编辑中"}' } });
  await requestSummaryResponse({ ...options, title: '自动 L1 总结' });
  await nextTick();
  expect(text(root)).toContain('手动 L1 总结');
  expect(nodes(root).find(n => n.type === 'textarea')!.props.value).toContain('编辑中');
  button(root, '关闭').props.onClick(); await nextTick();
  expect(text(root)).toContain('自动 L1 总结');
  expect(summaryResponses[1].attempts[0].draft).toContain('编辑中');
  button(root, '关闭').props.onClick(); await nextTick();
  expect(nodes(root).some(n => n.type === 'form')).toBe(false);
  expect(options.apply).not.toHaveBeenCalled();
  app.unmount();
});
