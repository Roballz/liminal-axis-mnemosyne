import { nameKey } from '../contextTags';
import type { LocalFields, RecallTagIndex } from './local-signals';

type Graph = Pick<ReturnType<RecallTagIndex['search']>, 'graphNames' | 'postings'>;
type Kind = 'person' | 'event' | 'term';
type Edge = { strength: number; sent: number };
type Node = { kind: Kind; term: string; members: Map<string, Edge>; degree: number; weight: number; mass: number };
type Bonus = { score: number; strongest: number; kind: Kind; term: string };
const damping = .72;
const maxSeeds = 6;

// Keep the strongest direct matches without sorting the entire candidate list twice.
function selectSeeds(scores: ReadonlyMap<string, number>, ids: Set<string>) {
  const best: { id: string; score: number }[] = [];
  for (const id of ids) {
    const score = scores.get(id)!;
    if (best.length > maxSeeds && score <= best[maxSeeds].score) continue;
    const at = best.findIndex(b => score > b.score);
    best.splice(at < 0 ? best.length : at, 0, { id, score });
    if (best.length > maxSeeds + 1) best.pop();
  }
  // If a common query matches many rows equally, don't pick arbitrary IDs at the cutoff.
  const tie = best[maxSeeds]?.score ?? 0;
  return best.filter(b => b.score > tie && b.score >= best[0].score * .42)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/**
 * Two personalized PageRank steps on summary → tag → summary, as in shujuku.
 * Only expand rows reached from this query. Reuse the Worker's forward documents
 * and inverted tag index, never build a quadratic summary-to-summary graph.
 */
export function pageRankBonuses(
  scores: ReadonlyMap<string, number>, seedIds: Set<string>,
  documents: ReadonlyMap<string, { tags?: LocalFields }>, graph: Graph, exclude: Set<string>,
) {
  const bonuses = new Map<string, Bonus>();
  const seeds = selectSeeds(scores, seedIds);
  if (!seeds.length || documents.size < 2) return bonuses;
  const total = seeds.reduce((sum, seed) => sum + seed.score, 0);
  const restart = new Map(seeds.map(seed => [seed.id, seed.score / total]));
  const nodes = new Map<string, Node | null>();

  // Drop hubs before walking their posting lists. Names, concepts and event IDs
  // have separate namespaces. Repetition/aliases keep only the strongest edge.
  function getNode(kind: Kind, value: string): Node | null {
    const term = kind === 'event' ? value : nameKey(value);
    const forms = kind === 'person' ? graph.graphNames(term) : [term];
    if (!forms.length) return null;
    const key = kind + ':' + forms[0];
    const cached = nodes.get(key);
    if (cached !== undefined) return cached;
    nodes.set(key, null);
    const limit = Math.min(128, Math.max(2, Math.floor(documents.size * (kind === 'term' ? .45 : .38))));
    const members = new Map<string, Edge>();
    const fields = kind === 'person' ? personFields : kind === 'event' ? eventFields : termFields;
    for (const form of forms) for (const [field, strength] of fields) {
      const ids = graph.postings.get(form)?.get(field);
      if (!ids) continue;
      if (ids.size > limit) return null;
      for (const id of ids) {
        if (exclude.has(id)) continue;
        if (strength > (members.get(id)?.strength ?? 0)) members.set(id, { strength, sent: 0 });
        if (members.size > limit) return null;
      }
    }
    if (members.size < 2) return null;
    let degree = 0;
    for (const edge of members.values()) degree += edge.strength;
    const idf = Math.log1p((documents.size + 1) / (members.size + 1));
    const node = { kind, term: forms[0], members, degree, weight: kind === 'term' ? idf : idf * idf, mass: 0 };
    nodes.set(key, node);
    return node;
  }

  function distribute(id: string, rank: number, active: Set<Node>) {
    const tags = documents.get(id)?.tags;
    if (!tags) return;
    const row = new Set<Node>();
    let entities = 0, concepts = 0;
    function link(kind: Kind, values?: string[]) {
      for (const value of values ?? []) {
        const node = getNode(kind, value);
        if (!node || row.has(node)) continue;
        row.add(node);
        const weight = node.weight * node.members.get(id)!.strength;
        if (kind === 'term') concepts += weight;
        else entities += weight;
      }
    }
    link('person', tags.participants); link('person', tags.mentioned);
    link('event', tags.eventIds);
    link('term', tags.concepts); link('term', tags.hooks);
    const entityShare = concepts ? (entities ? .74 : 0) : 1;
    for (const node of row) {
      const edge = node.members.get(id)!;
      const share = node.kind === 'term' ? (1 - entityShare) / concepts : entityShare / entities;
      edge.sent = rank * share * node.weight * edge.strength;
      node.mass += edge.sent;
      active.add(node);
    }
  }

  // First step: p1 = (1 - d) * restart + d * P * restart. Isolated rows never
  // exchange mass, so they can be omitted from both steps.
  const first = new Set<Node>();
  for (const [id, rank] of restart) distribute(id, rank, first);
  if (!first.size) return bonuses;
  const ranks = new Map<string, number>();
  for (const [id, rank] of restart) ranks.set(id, (1 - damping) * rank);
  for (const node of first) {
    const scale = damping * node.mass / node.degree;
    for (const [id, edge] of node.members) {
      ranks.set(id, (ranks.get(id) ?? 0) + scale * edge.strength);
      edge.sent = 0;
    }
    node.mass = 0;
  }

  // Second step: score only the part of p2 arriving from OTHER summaries.
  // Subtracting the row's own contribution before dividing by the tag's
  // degree removes self-return without enumerating every pair of members.
  const second = new Set<Node>();
  for (const [id, rank] of ranks) distribute(id, rank, second);
  for (const node of second) {
    const scale = damping / node.degree;
    for (const [id, edge] of node.members) {
      const incoming = scale * edge.strength * (node.mass - edge.sent);
      if (incoming <= 0) continue;
      const bonus = bonuses.get(id);
      if (!bonus) {
        bonuses.set(id, { score: incoming, strongest: incoming, kind: node.kind, term: node.term });
      } else {
        bonus.score += incoming;
        if (incoming > bonus.strongest) {
          bonus.strongest = incoming;
          bonus.kind = node.kind;
          bonus.term = node.term;
        }
      }
    }
  }

  // BM25 is unbounded. Scale the saturating bonus to this query's strongest
  // seed and discard negligible spillover before considering new candidates.
  let peak = 0;
  for (const [id, b] of bonuses) if (!restart.has(id)) peak = Math.max(peak, b.score);
  const tau = Math.max(.018, peak * .62);
  for (const [id, b] of bonuses) {
    if (b.score < .001) bonuses.delete(id);
    else b.score = .22 * seeds[0].score * b.score / (b.score + tau);
  }
  return bonuses;
}

type Weights = [keyof LocalFields, number][];
const personFields: Weights = [['participants', 1], ['mentioned', .75]];
const eventFields: Weights = [['eventIds', 1.5]];
const termFields: Weights = [['concepts', 1], ['hooks', 1.25]];
