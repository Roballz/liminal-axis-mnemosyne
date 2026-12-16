import type { SceneLocationIndex } from './apply';
import { reverseRelation, sceneLocationKey } from './sceneMap';
import type { MemScene, SceneRelation } from './types';

function side(value: string) {
  return value === '中央' ? value : value + (['上', '下'].includes(value) ? '方' : '侧');
}

// Keep notes on the most specific known fact. A via without a connection is only a note.
function relationNotes(link: SceneRelation) {
  const kind = link.kind === '普通' ? undefined : link.kind;
  const via = link.rel?.includes('连通') ? undefined : link.via;
  if (!kind && !via && !link.condition) return '';
  return `（${[kind, via, link.condition].filter(Boolean).join('，')}）`;
}

function describeRoute(target: string, link: SceneRelation) {
  const via = link.via ? (link.via.startsWith('经') ? link.via : '经' + link.via) : '';
  const route = link.way === '反向' ? `仅可从${target}${via}进入`
    : link.way === '单向' ? `仅可${via}单向通往${target}`
    : via ? `${via}通往${target}` : `与${target}连通`;
  return link.closed ? `原${route}，现已封闭` : route;
}

/** The summary prompt describes one source and target at a time. */
export function describeRelation(source: string, target: string, link: SceneRelation) {
  const clause: string[] = [];
  if (link.dir) clause.push(`${side(link.dir)}有${target}`);
  if (link.rel?.includes('相邻')) clause.push(`与${target}相邻`);
  if (link.rel?.includes('连通')) clause.push(describeRoute(target, link));
  return source + clause.join('，') + relationNotes(link);
}

/** Group each type of fact independently, retaining first-seen order within each sentence. */
function describeLocation(placement: string, relations?: { name: string; link: SceneRelation }[]): string {
  if (!relations?.length) return placement;
  const directions = new Map<string, string[]>();
  const adjacent: string[] = [];
  const annotated: string[] = [];
  const groups = new Map<string, { link: SceneRelation; names: string[] }>();
  for (const { name, link } of relations) {
    const connected = link.rel?.includes('连通');
    const notes = connected ? '' : relationNotes(link);
    if (link.dir) {
      const names = directions.get(link.dir) ?? [];
      names.push(link.rel ? name : name + notes);
      directions.set(link.dir, names);
    }
    if (link.rel?.includes('相邻')) {
      if (notes) annotated.push(`与${name}相邻${notes}`);
      else adjacent.push(name);
    }
    if (!connected) continue;
    const key = JSON.stringify([link.way ?? '双向', link.kind ?? '普通', link.via, link.condition, !!link.closed]);
    const group = groups.get(key) ?? { link, names: [] };
    group.names.push(name);
    groups.set(key, group);
  }
  const position = placement ? [placement] : [];
  for (const [dir, names] of directions) position.push(`${side(dir)}有${names.join('、')}`);
  const ordinary = adjacent.length ? `与${adjacent.join('、')}相邻` : '';
  const adjacency = [ordinary, annotated.join('；')].filter(Boolean).join('，');
  const routes: string[] = [];
  for (const { link, names } of groups.values()) {
    routes.push(describeRoute(names.join('、'), link) + relationNotes(link));
  }
  return [position.join('，'), adjacency, routes.join('；')].filter(Boolean).join('。');
}

/** Keep only remote nodes in this tree; anchor a detached subtree to its nearest shown parent. */
function remoteDirectory(nodes: MemScene[], byId: Map<string, MemScene>, label: (node: MemScene, min?: number) => string): string[] {
  if (!nodes.length) return [];
  const ids = new Set(nodes.map(node => node.id));
  const children = new Map<string, MemScene[]>();
  const groups = new Map<string, MemScene[]>();
  for (const node of nodes) {
    const tree = ids.has(node.parentId) ? children : groups;
    const parentId = tree === groups && !byId.has(node.parentId) ? '' : node.parentId;
    const siblings = tree.get(parentId) ?? [];
    siblings.push(node);
    tree.set(parentId, siblings);
  }
  const lines = ['### 其他已知地点', '缩进和 › 表示归属；「、」并列，不表示方位或通路。'];
  for (const [parentId, roots] of groups) {
    const parent = byId.get(parentId);
    const rootLeaves = parent ? roots.filter(node => !children.has(node.id)) : [];
    if (parent) lines.push(`- ${label(parent, 2)}${rootLeaves.length ? '：' + rootLeaves.map(node => node.name).join('、') : ''}`);
    const stack = roots.filter(node => !parent || children.has(node.id))
      .reverse().map(node => ({ node, depth: parent ? 1 : 0 }));
    while (stack.length) {
      const { node, depth } = stack.pop()!;
      const path = [node.name];
      let group = children.get(node.id) ?? [];
      // A single leaf is shorter after a colon; collapse only unbranched chains to another parent.
      while (group.length === 1 && children.has(group[0].id)) {
        path.push(group[0].name);
        group = children.get(group[0].id)!;
      }
      const leaves: string[] = [];
      const branches: MemScene[] = [];
      for (const child of group) {
        if (children.has(child.id)) branches.push(child);
        else leaves.push(child.name);
      }
      lines.push(`${'  '.repeat(depth)}- ${path.join(' › ')}${leaves.length ? '：' + leaves.join('、') : ''}`);
      for (let i = branches.length - 1; i >= 0; i--) stack.push({ node: branches[i], depth: depth + 1 });
    }
  }
  return lines;
}

function inside(node: MemScene, region: MemScene): boolean {
  return node.id === region.id || (node.path.length > region.path.length
    && region.path.every((part, i) => part.toLowerCase() === node.path[i].toLowerCase()));
}

/** Draft from saved structured facts only; do not copy descriptions that may contain secrets. */
export function buildSceneOverviewDraft(index: SceneLocationIndex, region: MemScene): string {
  const { byId, byParent } = index;
  const label = (node: MemScene) => index.names.label(node);
  const relations = new Map<string, { name: string; link: SceneRelation }[]>();
  for (const source of byId.values()) {
    for (const edge of source.links ?? []) {
      if (edge.kind === '秘密' || edge.kind === '隐蔽') continue;
      const target = byId.get(edge.targetId);
      if (!target || (!inside(source, region) && !inside(target, region))) continue;
      const flip = !inside(source, region);
      const here = flip ? target : source;
      const there = flip ? source : target;
      const rows = relations.get(here.id) ?? [];
      rows.push({ name: label(there), link: flip ? reverseRelation(edge) : edge });
      relations.set(here.id, rows);
    }
  }
  const lines: string[] = [];
  const stack = [{ node: region, depth: 0 }];
  while (stack.length) {
    const { node, depth } = stack.pop()!;
    const placement = depth && node.position ? side(node.position) : '';
    const detail = describeLocation(placement, relations.get(node.id));
    if (depth || detail) lines.push(`${'  '.repeat(Math.max(0, depth - 1))}- ${node.name}${detail ? '：' + detail : ''}`);
    const children = byParent.get(node.id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], depth: depth + 1 });
  }
  return lines.join('\n');
}

/** Linear scans of the current snapshot; never changes presence, storage, or the travel destination. */
export function sceneContext(index: SceneLocationIndex, current: MemScene | null, recent: string,
  preview?: { id: string; text: string }): string {
  const { byId, byName } = index;
  if (!byId.size) return '';
  const label = (node: MemScene, min = 1) => index.names.label(node, min);
  const lines = ['## 地图', '仅记录已知关系。排列不代表方位，相邻不代表连通，隐蔽或秘密通路不代表人物知情。'];
  const focus = new Set<string>();
  const areas = new Set<string>();
  const local = new Set<string>();
  let overviewRegion: MemScene | undefined;
  const detailed = new Set<string>();
  if (current) {
    lines.push('当前所在（由大到小）：' + current.path.join(' › '));
    focus.add(current.id);
    let node: MemScene | undefined = current;
    while (node && !detailed.has(node.id)) {
      if (!overviewRegion) {
        if (preview?.id === node.id && preview.text.trim()) {
          overviewRegion = { ...node, overview: { enabled: true, text: preview.text } };
        } else if (node.overview?.enabled && node.overview.text.trim()) overviewRegion = node;
      }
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

  const rank = (id: string) => id === current?.id ? 3 : detailed.has(id) ? 2 : local.has(id) ? 1 : 0;
  const related = new Map<string, { name: string; link: SceneRelation }[]>();
  for (const s of byId.values()) {
    for (const link of s.links ?? []) {
      const target = byId.get(link.targetId);
      if (!target || (!local.has(s.id) && !local.has(target.id))) continue;
      const flip = rank(target.id) > rank(s.id);
      const owner = flip ? target : s;
      const other = flip ? s : target;
      const entries = related.get(owner.id) ?? [];
      entries.push({ name: label(other), link: flip ? reverseRelation(link) : link });
      related.set(owner.id, entries);
    }
  }
  type Group = { names: string[]; rows: string[] };
  const nearby = new Map<string, Group>();
  const remote: MemScene[] = [], outside: MemScene[] = [];
  const root = current?.path[0]?.toLowerCase();
  function group(groups: Map<string, Group>, parent: string) {
    const entry = groups.get(parent) ?? { names: [], rows: [] };
    groups.set(parent, entry);
    return entry;
  }
  for (const s of byId.values()) {
    const hasDetail = detailed.has(s.id);
    const medium = local.has(s.id);
    const relations = related.get(s.id);
    const desc = hasDetail ? s.desc?.replace(/[\r\n]+/g, ' ').trim() : '';
    let placement = '';
    if (hasDetail || (medium && s.position) || relations?.length) {
      const parent = byId.get(s.parentId);
      if (parent) placement = `位于${label(parent)}${s.position ? side(s.position) : '内'}`;
    }
    const facts = describeLocation(placement, relations);
    if (facts || desc) {
      const row = `- ${label(s)}　${facts ? facts + '。' : ''}${desc || ''}`;
      if (chain.has(s.id)) lines.push(row);
      else group(nearby, s.parentId).rows.push(row);
    } else if (!chain.has(s.id)) {
      if (medium) group(nearby, s.parentId).names.push(s.name);
      else if (!overviewRegion || !inside(s, overviewRegion)) {
        (root && s.path[0].toLowerCase() !== root ? outside : remote).push(s);
      }
    }
  }
  function section(title: string, groups: Map<string, Group>) {
    if (!groups.size) return;
    lines.push('### ' + title);
    for (const [parent, { names, rows }] of groups) {
      const owner = byId.get(parent);
      if (names.length) lines.push(`- ${owner ? label(owner, 2) + '：' : '顶级地点：'}${names.join('、')}`);
      lines.push(...rows);
    }
  }
  if (overviewRegion) lines.push('### ' + label(overviewRegion) + '地图总览', overviewRegion.overview!.text.trim());
  section('所在区域与相关地点', nearby);
  // Keep the current top-level region's remaining directory together ahead of unrelated regions.
  // Reorder only name-only rows: do not promote them to local detail or expand their relations.
  for (const row of remoteDirectory(outside.length ? remote.concat(outside) : remote, byId, label)) lines.push(row);
  return lines.join('\n');
}
