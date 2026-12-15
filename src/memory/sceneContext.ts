import type { SceneLocationIndex } from './apply';
import { sceneLocationKey } from './sceneMap';
import type { MemScene, SceneRelation } from './types';

function side(value: string) {
  return value === '中央' ? value : value + (['上', '下'].includes(value) ? '方' : '侧');
}

export function describeRelation(a: string, b: string, link: SceneRelation) {
  const facts: string[] = [];
  if (link.dir) facts.push(`${b}在${a}${side(link.dir)}`);
  const connected = link.rel?.includes('连通');
  const single = connected && link.way && link.way !== '双向';
  const detail = [link.kind !== '普通' && link.kind, link.via, link.condition, link.closed && '已封闭'].filter(Boolean);
  if (link.rel && !single) facts.push(`${a}与${b}${link.rel}`);
  if (single) {
    if (link.rel === '相邻且连通') facts.push(`${a}与${b}相邻`);
    const [start, end] = link.way === '反向' ? [b, a] : [a, b];
    facts.push(`仅从${start}通往${end}`);
  }
  return facts.join('，') + (detail.length ? `（${detail.join('，')}）` : '');
}

/** One pass over the current snapshot. Never changes presence, storage, or the travel destination. */
export function sceneContext(index: SceneLocationIndex, current: MemScene | null, recent: string): string {
  const { byId, byName } = index;
  if (!byId.size) return '';
  const label = (node: MemScene, min = 1) => index.names.label(node, min);
  const lines = ['## 地图', '仅记录已知关系。排列不代表方位，相邻不代表连通，隐蔽或秘密通路不代表人物知情。'];
  const focus = new Set<string>();
  const areas = new Set<string>();
  const local = new Set<string>();
  const detailed = new Set<string>();
  if (current) {
    lines.push('当前所在（由大到小）' + current.path.join(' › '));
    focus.add(current.id);
    let node: MemScene | undefined = current;
    while (node && !detailed.has(node.id)) {
      detailed.add(node.id);
      local.add(node.id);
      node = byId.get(node.parentId);
    }
  }
  const chain = new Set(detailed);
  const text = sceneLocationKey(recent);
  const qualified = (needle: string, source: string) => {
    for (let at = source.indexOf(needle); at !== -1; at = source.indexOf(needle, at + 1)) {
      if (!/[0-9a-z]$/.test(needle) || !/[0-9a-z]/.test(source[at + needle.length] ?? '')) return true;
    }
    return false;
  };
  if (text) {
    const flat = text.replace(/[\s›>＞/／→｜|－-]+/g, '');
    for (const [name, group] of byName) {
      if (!name || !qualified(name, text)) continue;
      if (group.length === 1) {
        // A one-character name alone in prose is too ambiguous. Accept a qualified mention.
        if (name.length > 1 || text === name || text.includes('【' + name + '】')) focus.add(group[0].id);
      } else {
        const hits = group.filter(s => flat.includes(sceneLocationKey(label(s).replaceAll(' › ', ''))));
        if (hits.length === 1) focus.add(hits[0].id);
      }
    }
  }
  // A title containing the full path must not turn the world and all its regions into destinations.
  const ancestors = new Set<string>();
  for (const id of focus) {
    let parent = byId.get(id)?.parentId;
    while (parent && !ancestors.has(parent)) {
      ancestors.add(parent);
      parent = byId.get(parent)?.parentId;
    }
  }
  for (const id of ancestors) if (id !== current?.id) focus.delete(id);
  for (const id of focus) {
    const node = byId.get(id)!;
    detailed.add(id);
    areas.add(id);
    // Room + floor, or the equivalent two local levels. Don't expand the entire world.
    if (node.path.length >= 3) areas.add(node.parentId);
    const grand = byId.get(node.parentId)?.parentId;
    if (grand && node.path.length >= 5) areas.add(grand);
  }
  // A relation touching a focus is relevant, but don't recursively unfold the entire connected graph.
  for (const s of byId.values()) {
    for (const edge of s.links ?? []) {
      if (focus.has(s.id)) local.add(edge.targetId);
      if (focus.has(edge.targetId)) local.add(s.id);
    }
  }
  for (const s of byId.values()) {
    if (areas.has(s.id) || areas.has(s.parentId) || (s.path.length > 3 && areas.has(byId.get(s.parentId)?.parentId ?? ''))) local.add(s.id);
  }

  const nearby = new Map<string, string[]>();
  const remote = new Map<string, string[]>();
  const routes: string[] = [];
  const detail: string[] = [];
  for (const s of byId.values()) {
    const hasDetail = detailed.has(s.id);
    const pos = s.position ? '（' + side(s.position) + '）' : '';
    if (hasDetail && (s.desc || pos)) {
      const desc = s.desc?.replace(/[\r\n]+/g, ' ').trim();
      detail.push(`- ${label(s)}${pos}${desc ? '　' + desc : ''}`);
    }
    // The current path already names every ancestor; retain the parent for all other groups.
    if (!chain.has(s.id)) {
      const medium = local.has(s.id);
      const groups = medium ? nearby : remote;
      const list = groups.get(s.parentId) ?? [];
      list.push(s.name + (medium && !hasDetail ? pos : ''));
      groups.set(s.parentId, list);
    }
    for (const link of s.links ?? []) {
      const target = byId.get(link.targetId);
      if (!target || (!local.has(s.id) && !local.has(target.id))) continue;
      routes.push('- ' + describeRelation(label(s), label(target), link));
    }
  }
  function section(title: string, groups: Map<string, string[]>) {
    if (!groups.size) return;
    lines.push('### ' + title);
    for (const [parent, names] of groups) {
      const owner = byId.get(parent);
      lines.push(`- ${owner ? label(owner, 2) + '含' : '顶级地点有'}${names.join('、')}`);
    }
  }
  lines.push(...detail);
  section('所在区域与相关地点', nearby);
  if (routes.length) lines.push('### 方位与通路', ...routes);
  section('其他已知地点', remote);
  return lines.join('\n');
}
