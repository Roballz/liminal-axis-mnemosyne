import { nameKey, type RecallContext, type SummaryTags } from '../contextTags';

export type LocalFields = Pick<SummaryTags, 'participants' | 'mentioned' | 'concepts' | 'hooks' | 'eventIds'>;
export interface LocalPerson { name: string; aliases?: string[] }
export interface LocalQuery {
  pageRankEnabled?: boolean;
  people?: LocalPerson[];
  /** Query 确认的检索对象，独立于名册和当前在场名单。 */
  queryPeople?: string[];
  events?: { id: string; title: string }[];
  context?: RecallContext;
  participantWeight?: number;
  eventWeight?: number;
}
type Field = keyof LocalFields;
const fields: Field[] = ['participants', 'mentioned', 'concepts', 'hooks', 'eventIds'];
const singleChar = /^.$/u;

// A shared nickname (including a collision with someone's actual name) cannot
// introduce another identity. The literal spelling remains searchable.
export function personNames(people: LocalPerson[]) {
  const owners = new Map<string, Set<string>>();
  const singleAliases = new Set<string>();
  for (const person of people) {
    const name = nameKey(person.name);
    for (const value of [name, ...(person.aliases ?? [])]) {
      const term = nameKey(value);
      if (!term || !name) continue;
      // 单字别名留给模型按语境辨认，不建立任一方向的本地扩展。
      if (term !== name && singleChar.test(term)) {
        singleAliases.add(term);
        continue;
      }
      const set = owners.get(term) ?? new Set<string>();
      set.add(name); owners.set(term, set);
    }
  }
  const byName = new Map<string, Set<string>>();
  for (const [term, names] of owners) {
    if (names.size !== 1) continue;
    const [name] = names;
    const set = byName.get(name) ?? new Set([name]);
    set.add(term); byName.set(name, set);
  }
  return { ambiguous: (term: string) => (owners.get(term)?.size ?? 0) > 1, resolve(term: string): string[] {
    const names = owners.get(term);
    // 旧人物标签和 CONTEXT 也能直接传入别名。若另有人以该字为主名，仍按主名查。
    if (!names && singleAliases.has(term)) return [];
    return names?.size === 1 ? [...(byName.get([...names][0]) ?? [term])] : [term];
  }, terms: owners.keys() };
}

// Latin nicknames should match words; Chinese names frequently adjoin verbs.
const latinWord = /[A-Za-z0-9_]/;
function containsTerm(text: string, term: string): boolean {
  for (let at = text.indexOf(term); at >= 0; at = text.indexOf(term, at + 1)) {
    if (latinWord.test(term[0]) && latinWord.test(text[at - 1] ?? '')) continue;
    if (latinWord.test(term.at(-1)!) && latinWord.test(text[at + term.length] ?? '')) continue;
    return true;
  }
  return false;
}

export class RecallTagIndex {
  private postings = new Map<string, Map<Field, Set<string>>>();
  private prefixes = new Map<string, Set<string>>();

  update(id: string, tags: LocalFields | undefined, add: boolean) {
    for (const field of fields) for (const value of tags?.[field] ?? []) {
      const term = field === 'eventIds' ? value : nameKey(value);
      if (!term) continue;
      const postings = this.postings.get(term) ?? new Map<Field, Set<string>>();
      const docs = postings.get(field) ?? new Set<string>();
      if (add) {
        docs.add(id); postings.set(field, docs); this.postings.set(term, postings);
        if (field !== 'eventIds') {
          const group = this.prefixes.get(term[0]) ?? new Set<string>();
          group.add(term); this.prefixes.set(term[0], group);
        }
      } else {
        docs.delete(id);
        if (!docs.size) postings.delete(field);
        if (!postings.size) {
          this.postings.delete(term);
          const group = this.prefixes.get(term[0]);
          group?.delete(term);
          if (!group?.size) this.prefixes.delete(term[0]);
        }
      }
    }
  }

  search(queries: string[], options: LocalQuery, size: number, exclude: Set<string>, seedIds?: Set<string>) {
    const scores = new Map<string, number>();
    const expanded = new Map<string, string>();
    const names = personNames(options.people ?? []);
    const input = queries.map(nameKey).join('\n');

    const matched = new Set<string>();
    for (const ch of new Set(input.split(''))) {
      for (const term of this.prefixes.get(ch) ?? []) if (containsTerm(input, term)) matched.add(term);
    }
    for (const term of names.terms) if (!singleChar.test(term) && containsTerm(input, term)) matched.add(term);
    // Each identity/term contributes only its strongest field match per summary,
    // even when multiple queries repeat it or both nickname and name appear.
    type Match = { score: number; reason: string };
    const groups = new Map<string, Map<string, Match>>();
    function record(group: string, docs: Set<string> | undefined, weight: number, reason: string, explicit = true) {
      if (!docs?.size || weight <= 0) return;
      const importance = Math.min(4, Math.log1p((size + 1) / (docs.size + 1)));
      const contributions = groups.get(group) ?? new Map<string, Match>();
      // Share one match across the posting list. Only finalists get a display string.
      const match = { score: importance * weight, reason };
      for (const id of docs) if (!exclude.has(id)) {
        if (explicit) seedIds?.add(id);
        if (match.score > (contributions.get(id)?.score ?? 0)) contributions.set(id, match);
      }
      groups.set(group, contributions);
    }
    // 先处理明确检索的人物，再处理同场偏好。同一人的别名无需重复遍历命中摘要。
    const participantWeight = options.participantWeight ?? .45;
    const visited = new Set<string>();
    const person = (term: string, explicit: boolean) => {
      if (!term || visited.has(term)) return;
      const forms = names.resolve(term);
      if (!forms.length) return;
      const group = 'person:' + forms[0];
      for (const form of forms) {
        visited.add(form);
        const postings = this.postings.get(form);
        const label = form === term ? form : term + '→' + form;
        if (explicit && form !== term && !singleChar.test(form)) expanded.set(form, label);
        record(group, postings?.get('participants'), explicit ? 1.8 : participantWeight, (explicit ? '在场 ' : '同场 ') + label, explicit);
        if (explicit) record(group, postings?.get('mentioned'), 1.4, '提及 ' + label);
      }
    };
    for (const term of matched) {
      // 旧人物标签也会进入 matched。单字只允许经结构化名单认人，概念和伏笔照常匹配。
      if (!singleChar.test(term)) person(term, true);
      const postings = this.postings.get(term);
      record('term:' + term, postings?.get('concepts'), 2, '概念 ' + term);
      record('term:' + term, postings?.get('hooks'), 2.5, '伏笔 ' + term);
    }
    for (const term of options.queryPeople ?? []) person(nameKey(term), true);
    if (participantWeight > 0) for (const term of options.context?.participants ?? []) person(nameKey(term), false);
    // Multiple segments of one event can overlap. Count only the strongest
    // current-event match per summary.
    for (const event of options.events ?? []) {
      const title = nameKey(event.title);
      if (title && containsTerm(input, title)) record('event', this.postings.get(event.id)?.get('eventIds'), 2, '事件 ' + event.title);
    }
    for (const id of options.context?.eventIds ?? [])
      record('event', this.postings.get(id)?.get('eventIds'), (options.eventWeight ?? .15) * 5,
        '同事件 ' + (options.events?.find(e => e.id === id)?.title ?? id), false);
    for (const contributions of groups.values()) for (const [id, match] of contributions)
      scores.set(id, (scores.get(id) ?? 0) + match.score);
    function reasonsFor(id: string) {
      const reasons: string[] = [];
      if (scores.has(id)) for (const contributions of groups.values()) {
        const match = contributions.get(id);
        if (match) reasons.push(match.reason);
        if (reasons.length === 5) break;
      }
      return reasons;
    }
    // 只从结构化标签连边。共用别名不能充当中转，单字主名仍须由名单确认。
    function graphNames(term: string) {
      if (names.ambiguous(term)) return [];
      const forms = names.resolve(term);
      if (!forms.length || names.ambiguous(forms[0])) return [];
      return singleChar.test(forms[0]) && !visited.has(forms[0]) ? [] : forms;
    }
    return { scores, expanded, reasonsFor, graphNames, postings: this.postings };
  }
}
