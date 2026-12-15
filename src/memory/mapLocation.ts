import type { SceneLocationIndex } from './apply';
import { sceneLocationKey as key } from './sceneMap';
import type { MemScene } from './types';

/** Map display alone can fall back to a shared ancestor. Item and NPC rules stay independent. */
export function mapLocation(index: SceneLocationIndex, here: string, path?: string[]): MemScene | null {
  const { byName, byId } = index;
  const parts = (path ?? []).map(key).filter(Boolean);
  const exact = (p: string[]) => {
    const node = byId.get('scene:' + p.join('/'));
    const matches = (n: MemScene) => n.path.length === p.length && n.path.every((s, i) => key(s) === p[i]);
    if (node && matches(node)) return node;
    // Existing ids retain emoji variation selectors, while lookup keys ignore them.
    const hits = byName.get(p.at(-1)!)?.filter(matches);
    return hits?.length === 1 ? hits[0] : null;
  };
  function shared(nodes: MemScene[]) {
    if (!nodes.length) return null;
    if (nodes.length === 1) return nodes[0];
    const common = nodes[0].path.map(key);
    for (const node of nodes) {
      let n = 0;
      while (n < common.length && n < node.path.length && common[n] === key(node.path[n])) n++;
      if (!n) return null;
      common.length = n;
    }
    return exact(common);
  }
  function suffix(p: string[]) {
    const choices = byName.get(p.at(-1)!) ?? [];
    if (p.length === 1) return choices;
    return choices.filter(s => s.path.length >= p.length &&
      p.every((v, i) => key(s.path[s.path.length - p.length + i]) === v));
  }
  function knownPrefix(p: string[]) {
    for (let i = p.length; i > 0; i--) {
      const match = exact(p.slice(0, i));
      if (match) return match;
    }
    return null;
  }

  let candidates: MemScene[] = [];
  if (parts.length) {
    const full = exact(parts);
    if (full) return full;
    candidates = suffix(parts);
    if (candidates.length === 1) return candidates[0];
    if (!candidates.length && parts.length > 1) return knownPrefix(parts);
  }
  const text = key(here) || parts[0] || '';
  if (!text) return null;
  const literal = byName.get(text);
  const tokens = literal ? [text] : text.split(/(?:->|[›>＞/／\\→｜|])/.test(text)
    ? /(?:->|[›>＞/／\\→｜|])/ : /[-－—–]/).map(key);
  if (tokens.length > 1) {
    const matches = suffix(tokens);
    const selected = matches.length ? shared(matches) : knownPrefix(tokens);
    if (!candidates.length || (selected && candidates.includes(selected))) return selected;
    return shared(candidates);
  }

  if (literal && !candidates.length) return shared(literal);
  if (candidates.length && text === parts.at(-1)) return shared(candidates);
  const allowed = candidates.length ? new Set(candidates) : null;

  // Match complete contiguous names ending at the named room. If an intervening level
  // is missing (乙城客厅), only the explicitly known prefix 乙城 is safe to show.
  let best = 0, prefix = 0;
  const hits: MemScene[] = [], parents: MemScene[] = [];
  for (const [name, group] of byName) {
    if (!name || !text.includes(name)) continue;
    if (text.startsWith(name) && name.length >= prefix) {
      if (name.length > prefix) parents.length = 0;
      prefix = name.length;
      for (const node of group) parents.push(node);
    }
    if (!text.endsWith(name)) continue;
    for (const node of group) {
      if (allowed && !allowed.has(node)) continue;
      let start = text.length - name.length, count = 1;
      for (let i = node.path.length - 2; start && i >= 0; i--) {
        const segment = key(node.path[i]);
        if (!text.endsWith(segment, start)) break;
        start -= segment.length;
        count++;
      }
      if (start) continue;
      if (count < best) continue;
      if (count > best) hits.length = 0;
      best = count;
      hits.push(node);
    }
  }
  if (hits.length) return shared(hits);
  if (!candidates.length) return shared(parents);
  const parent = shared(parents);
  if (parent && candidates.some(n => n.path.length > parent.path.length
    && parent.path.every((v, i) => key(v) === key(n.path[i])))) return parent;
  return shared(candidates);
}

/** One bottom-up pass, including descendants omitted from the folded view. */
export function descendantCounts(byParent: Map<string, MemScene[]>) {
  const counts = new Map<string, number>();
  const order = [...(byParent.get('') ?? [])];
  for (const node of order) {
    const children = byParent.get(node.id);
    if (children) for (const child of children) order.push(child);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const { id, parentId } = order[i];
    if (parentId) counts.set(parentId, (counts.get(parentId) ?? 0) + 1 + (counts.get(id) ?? 0));
  }
  return counts;
}
