import type { MemScene, SceneDelta, SceneLinkDelta, SceneRelation } from './types';

const opposite = new Map([
  ['东', '西'], ['南', '北'], ['东北', '西南'], ['东南', '西北'], ['上', '下'],
].flatMap(([a, b]): [string, string][] => [[a, b], [b, a]]));
export const directions = ['东', '东南', '南', '西南', '西', '西北', '北', '东北', '上', '下'];
export const positions = ['中央', ...directions];

export function reverseRelation<T extends SceneRelation>(value: T): T {
  const copy = { ...value };
  if (value.dir) copy.dir = opposite.get(value.dir);
  if (value.way === '单向') copy.way = '反向';
  if (value.way === '反向') copy.way = '单向';
  return copy;
}

function direction(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/[侧方]$/, '').replace(/^中心$/, '中央') : '';
}

function cleanLink(value: unknown, manual: boolean): SceneLinkDelta | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  const targets = (Array.isArray(raw.to) ? raw.to : [raw.to])
    .flatMap(t => typeof t === 'string' && t.trim() ? [t.trim()] : []);
  if (!targets.length) return null;
  const to = targets.length === 1 ? targets[0] : targets;
  const target = manual && typeof raw.targetId === 'string' && typeof to === 'string' ? { to, targetId: raw.targetId } : { to };
  if (manual && raw.remove === true) return { ...target, remove: true };
  const patch: SceneRelation = {};
  const dir = direction(raw.dir);
  if (opposite.has(dir)) patch.dir = dir;
  if (raw.rel === '相邻' || raw.rel === '连通' || raw.rel === '相邻且连通') patch.rel = raw.rel;
  if (raw.kind === '普通' || raw.kind === '隐蔽' || raw.kind === '秘密') patch.kind = raw.kind;
  else if (raw.secret === true) patch.kind = '秘密';
  if (raw.way === '单向' || raw.way === '反向' || raw.way === '双向') patch.way = raw.way;
  if (typeof raw.closed === 'boolean') patch.closed = raw.closed;
  for (const k of ['via', 'condition'] as const) {
    const s = raw[k];
    if (typeof s === 'string' && s.trim()) patch[k] = s.trim().replace(/[\r\n]+/g, ' ');
  }
  if (!Object.keys(patch).length) return null;
  return { ...target, ...patch, ...(manual && raw.replace === true && (patch.dir || patch.rel) ? { replace: true } : {}) };
}

export function spatialPatch(raw: Record<string, unknown>, manual: boolean): Partial<SceneDelta> {
  const patch: Partial<SceneDelta> = {};
  const pos = direction(raw.position);
  if (positions.includes(pos) || (manual && raw.position === '')) patch.position = pos;
  const overview = raw.overview;
  if (manual && overview && typeof overview === 'object' && 'enabled' in overview && 'text' in overview
    && typeof overview.enabled === 'boolean' && typeof overview.text === 'string') {
    patch.overview = { enabled: overview.enabled, text: overview.text };
  }
  if (Array.isArray(raw.links)) {
    const links = raw.links.map(l => cleanLink(l, manual)).filter((l): l is SceneLinkDelta => !!l);
    if (links.length) patch.links = links;
  }
  return patch;
}

export function sceneLocationKey(s: string | undefined): string {
  return (s ?? '').replace(/[\uFE0E\uFE0F]/g, '').trim().toLowerCase();
}

/** Index only repeated names by suffix. A null entry is ambiguous, never a fallback to an ancestor. */
export class SceneNames {
  readonly byName = new Map<string, MemScene[]>();
  private readonly suffixes = new Map<string, MemScene | null>();

  private indexSuffixes(node: MemScene) {
    const path = node.path.map(sceneLocationKey);
    for (let i = path.length - 2; i >= 0; i--) {
      const k = path.slice(i).join('/');
      this.suffixes.set(k, this.suffixes.has(k) ? null : node);
    }
  }

  register(node: MemScene) {
    const key = sceneLocationKey(node.name);
    const nodes = this.byName.get(key) ?? [];
    if (nodes.length === 1) this.indexSuffixes(nodes[0]);
    if (nodes.length) this.indexSuffixes(node);
    nodes.push(node);
    this.byName.set(key, nodes);
  }

  label(node: MemScene, min = 1): string {
    if ((this.byName.get(sceneLocationKey(node.name))?.length ?? 0) > 1) {
      min = Math.max(min, 2);
      while (min < node.path.length && !this.suffixes.get(node.path.slice(-min).map(sceneLocationKey).join('/'))) min++;
    }
    return node.path.slice(-min).join(' › ');
  }

  /** undefined permits the old free-text fallback. null rejects ambiguity, skipped or reversed segments. */
  match(location: string): MemScene | null | undefined {
    const key = sceneLocationKey(location);
    const literal = this.byName.get(key);
    if (literal) return literal.length === 1 ? literal[0] : null;
    // Separate on explicit path delimiters first, keeping names like A-101 intact.
    const sep = /(?:->|[›>＞/／\\→｜|])/;
    const parts = key.split(sep.test(key) ? sep : /[-－—–]/).map(s => s.trim());
    if (parts.length < 2) return undefined;
    if (parts.some(p => !p)) return null;
    const choices = this.byName.get(parts.at(-1)!);
    if (!choices) return null;
    if (choices.length > 1) return this.suffixes.get(parts.join('/')) ?? null;
    const node = choices[0];
    const offset = node.path.length - parts.length;
    return offset >= 0 && parts.every((part, i) => sceneLocationKey(node.path[offset + i]) === part) ? node : null;
  }
}

interface Pair { from: MemScene; to: MemScene; data: SceneRelation }
function pairKey(a: string, b: string) {
  return JSON.stringify(a < b ? [a, b] : [b, a]);
}

/** One short-lived index per replay. No pointers into other branches or cyclic data in snapshots. */
export class SceneReplay {
  readonly byId = new Map<string, MemScene>();
  private names = new SceneNames();
  private readonly pairs = new Map<string, Pair>();

  register(node: MemScene) {
    this.byId.set(node.id, node);
    this.names.register(node);
  }

  // Called only after a move/merge or removal. The moved nodes already carry their new ids.
  rebuild(scenes: MemScene[], merged?: Map<MemScene, MemScene>) {
    this.byId.clear();
    this.names = new SceneNames();
    for (const node of scenes) this.register(node);
    const previous = [...this.pairs.values()];
    this.pairs.clear();
    for (const edge of previous) {
      const a = merged?.get(edge.from) ?? edge.from;
      const b = merged?.get(edge.to) ?? edge.to;
      if (a !== b && this.byId.has(a.id) && this.byId.has(b.id)) this.merge(a, b, edge.data);
    }
  }

  /** Only migrate unambiguous location references on an explicit user move. Free prose stays untouched. */
  followLocations(records: { location?: string }[], rootId: string) {
    const attached: [{ location?: string }, MemScene][] = [];
    const root = this.byId.get(rootId);
    for (const record of records) {
      if (!record.location) continue;
      const place = this.names.match(record.location);
      if (root && place && root.path.every((seg, i) => place.path[i]?.toLowerCase() === seg.toLowerCase())) {
        attached.push([record, place]);
      }
    }
    return () => {
      for (const [record, place] of attached) {
        if (record.location && this.names.match(record.location) !== place) record.location = place.path.join(' › ');
      }
    };
  }

  patch(node: MemScene, entry: SceneDelta, time: number) {
    if (entry.position !== undefined) {
      node.position = entry.position || undefined;
      node.updatedAt = time;
    }
    if (entry.overview !== undefined) {
      node.overview = { ...entry.overview };
      node.updatedAt = time;
    }
    for (const { to, targetId, replace, remove, ...patch } of entry.links ?? []) {
      for (const name of Array.isArray(to) ? to : [to]) {
        const target = targetId ? this.byId.get(targetId) : this.names.match(name);
        if (!target || target === node) continue;
        if (remove) this.pairs.delete(pairKey(node.id, target.id));
        else this.merge(node, target, patch, replace);
        node.updatedAt = target.updatedAt = time;
      }
    }
  }

  private merge(from: MemScene, to: MemScene, patch: SceneRelation, replace = false) {
    const key = pairKey(from.id, to.id);
    const old = this.pairs.get(key);
    if (!old || replace) {
      if (patch.rel || patch.dir) this.pairs.set(key, { from, to, data: patch });
      return;
    }
    const oriented = old.from === from ? patch : reverseRelation(patch);
    const data = { ...old.data, ...oriented };
    if (old.data.rel && patch.rel && old.data.rel !== patch.rel) data.rel = '相邻且连通';
    old.data = data;
  }

  finish() {
    for (const { from, to, data } of this.pairs.values()) {
      (from.links ??= []).push({ targetId: to.id, to: to.path.join(' › '), ...data });
    }
  }
}

/** Only materialize the reverse side while editing one node. */
export function sceneRelations(scenes: MemScene[], id: string): Map<string, SceneRelation> {
  const rows = new Map<string, SceneRelation>();
  for (const node of scenes) {
    for (const { targetId, to: _path, ...data } of node.links ?? []) {
      if (node.id === id) rows.set(targetId, data);
      else if (targetId === id) rows.set(node.id, reverseRelation(data));
    }
  }
  return rows;
}
