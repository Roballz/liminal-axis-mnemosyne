import { PLAN_TEXT_MAX_CHARS } from './limits';
/** Versioned metadata kept separate from the embedding document. */
export interface SummaryTags {
  version: 1;
  /** Omitted = old/unknown, [] = explicitly nobody identified. */
  participants?: string[];
  mentioned?: string[];
  concepts?: string[];
  hooks?: string[];
  planIds: string[];
  eventIds: string[];
  public?: { reason: string };
}
export interface EventHint {
  id: string;
  title: string;
  status: string;
  latest?: string;
  archived?: boolean;
  needsReview?: boolean;
}
export interface RecallContext {
  participants: string[];
  planIds: string[];
  eventIds: string[];
}
export const shortText = (v: unknown, max: number) => typeof v === 'string' ? Array.from(v.trim().replace(/\s+/g, ' ')).slice(0, max).join('') : '';
export function textList(v: unknown, max = 50): string[] {
  return Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === 'string').map(s => shortText(s, 200)).filter(Boolean))].slice(0, max) : [];
}
export const recallFields = ['mentioned', 'concepts', 'hooks'] as const;
export function recallTerms(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const terms = new Map<string, string>();
  for (const entry of value) {
    const term = shortText(entry, 60);
    if (term && !terms.has(nameKey(term))) terms.set(nameKey(term), term);
    if (terms.size === 12) break;
  }
  return [...terms.values()];
}
export const splitTerms = (text: string) => recallTerms(text.split(/[、,，;；\n]/));
export function normalizeTags(value: unknown): SummaryTags | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, any>;
  const tags: SummaryTags = { version: 1, planIds: textList(v.planIds), eventIds: textList(v.eventIds) };
  if (Array.isArray(v.participants)) tags.participants = textList(v.participants).map(s => shortText(s, 60));
  for (const key of recallFields) {
    if (Array.isArray(v[key])) tags[key] = recallTerms(v[key]);
  }
  if (v.public && typeof v.public === 'object') {
    const reason = shortText(v.public.reason, 200);
    if (reason) tags.public = { reason };
  }
  return tags;
}
/** Plan links are disabled; models may only link supplied events. Publication is manual. */
export function generatedTags(value: unknown, _plans: { id: string }[], events: EventHint[], previous?: SummaryTags): SummaryTags | undefined {
  const tags = normalizeTags(value) ?? (previous ? { ...previous } : undefined);
  if (!tags) return undefined;
  tags.planIds = [];
  tags.eventIds = tags.eventIds.filter(id => events.some(e => e.id === id));
  delete tags.public;
  if (previous?.public) tags.public = previous.public;
  return tags;
}
export function resolvePlanRef(id: string, plans: { id: string }[]): string | undefined {
  if (plans.some(p => p.id === id)) return id;
  const index = /^p(\d+)$/i.exec(id);
  return index ? plans[Number(index[1]) - 1]?.id : undefined;
}
export function planTitle(plan: { title?: string; content: string }): string {
  return shortText(plan.content, PLAN_TEXT_MAX_CHARS);
}
export const nameKey = (s: string) => s.normalize('NFKC').trim().toLocaleLowerCase();

export function validTags(value: unknown): value is SummaryTags {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as SummaryTags;
  const n = normalizeTags(v);
  if (!n || v.version !== 1 || Object.keys(v).some(k => !['version', 'participants', 'mentioned', 'concepts', 'hooks', 'planIds', 'eventIds', 'public'].includes(k))) return false;
  for (const key of ['participants', 'mentioned', 'concepts', 'hooks', 'planIds', 'eventIds'] as const)
    if (JSON.stringify(v[key]) !== JSON.stringify(n[key])) return false;
  return v.public === undefined || (!!n.public && typeof v.public.reason === 'string' && v.public.reason === n.public.reason && Object.keys(v.public).length === 1);
}
