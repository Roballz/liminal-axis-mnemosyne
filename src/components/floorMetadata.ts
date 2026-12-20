import { nameKey, normalizeTags, type SummaryTags } from '@/memory/contextTags';
import { detailId, fmtLifeDetail, lifeDetailSubject, type LifeHistory } from '@/memory/lifeDetails';
import { sameSourceSnapshot, sourceSnapshot } from '@/memory/source-snapshot';
import type { LeafExtra, LifeDetailAdd, StoredDelta } from '@/memory/types';
import { floorLifeHistory } from '@/memory/store';
import { getContext } from '@/st/context';
import { getLeaf, leafValid } from '@/memory/apply';

export const tagLabels = { participants: '在场人物', mentioned: '提及人员', concepts: '概念', hooks: '伏笔' };
export type TagField = keyof typeof tagLabels;

// 不按旧下标直接写入。只在打开编辑时留存该楼的这部分数据，不复制正文或其它增量。
export function captureField(floor: number, shown: LeafExtra, field: TagField | Row) {
  const ctx = getContext(), chat = ctx?.chat, chatId = ctx?.getCurrentChatId?.();
  const message = chat?.[floor], leaf = getLeaf(message), swipe = message?.swipe_id ?? 0;
  const read = (l: LeafExtra) => {
    if (typeof field === 'string') return l.tags?.[field];
    const ops = l.delta.lifeDetails;
    if (!ops) return undefined;
    return [ops[field.op]?.[field.index], ops.remove?.includes(field.id),
      floorLifeHistory(ops)?.get(field.op + ':' + field.index)];
  };
  const saved = sourceSnapshot(read(shown));
  return () => {
    const now = getContext();
    return !!chat && now?.chat === chat && now.getCurrentChatId?.() === chatId && chat[floor] === message &&
      !!message && !message.extra?.bbs_omit && (message.swipe_id ?? 0) === swipe && leafValid(message) &&
      !!leaf && getLeaf(message) === leaf && leaf.id === shown.id && sameSourceSnapshot(read(leaf), saved);
  };
}

export function changeTerm(tags: SummaryTags | undefined, field: TagField, index: number, value: string | null) {
  const current: SummaryTags = normalizeTags(tags) ?? { version: 1 as const, planIds: [], eventIds: [] };
  const list = [...(current[field] ?? [])];
  if (index < -1 || index >= list.length || (index < 0 && value === null)) throw Error('标签已变化，请重新打开');
  if (value === null) list.splice(index, 1);
  else {
    const text = value.trim().replace(/\s+/g, ' ');
    if (!text || Array.from(text).length > 60) throw Error('单个标签请填写 1–60 个字');
    if (list.some((term, i) => i !== index && nameKey(term) === nameKey(text))) throw Error('这一栏已有相同标签');
    if (index < 0) list.push(text);
    else list[index] = text;
    if (list.length > (field === 'participants' ? 50 : 12)) throw Error('这一栏的标签已达上限');
  }
  return { ...current, [field]: list };
}

type Ops = NonNullable<StoredDelta['lifeDetails']>;
type Row = {
  key: string; op: keyof Ops; index: number; id: string;
  text: string; sub: string; detail?: LifeDetailAdd;
};
const tierLabels = { active: '恢复时效层', pinned: '置顶', archive: '沉降' };
export const lifeLabels = { add: '新增', update: '更新', archive: '沉降', remove: '移除' };
export function lifeRows(leaf: LeafExtra, user: string, history?: ReturnType<LifeHistory['get']>): Row[] {
  const ops = leaf.delta.lifeDetails;
  if (!ops) return [];
  const rows: Row[] = [], cancelled = new Set<string>();
  const removed = new Set(Array.isArray(ops.remove) ? ops.remove : []);
  function push(op: keyof Ops, index: number, id: string, detail?: LifeDetailAdd, tier = '') {
    const fields = op === 'update' ? ops?.update?.[index] : detail;
    const sub = [tier, fields?.subject && op === 'update' ? '调整归属' : '',
      fields?.topics && '主题 · ' + (fields.topics.join(' / ') || '清空'),
      fields?.anchors && '关键词 · ' + (fields.anchors.join(' / ') || '清空'),
      fields?.until !== undefined && (fields.until ? '至 ' + fields.until : '改为长期')].filter(Boolean).join('　');
    const text = detail ? fmtLifeDetail(detail, user)
      : fields?.text ? '原条目已失效 · ' + fields.text : '原条目已失效';
    rows.push({ key: 'life:' + op + ':' + index, op, index, id, detail, text, sub });
  }
  if (Array.isArray(ops.add)) ops.add.forEach((add, i) => {
    if (!add?.text?.trim()) return;
    const id = detailId(leaf.id, i);
    if (removed.has(id)) cancelled.add(id);
    else push('add', i, id, add);
  });
  if (Array.isArray(ops.update)) ops.update.forEach((patch, i) => {
    if (!patch?.id) return;
    if (!cancelled.has(patch.id)) push('update', i, patch.id, history?.get('update:' + i), patch.tier ? tierLabels[patch.tier] : '');
  });
  for (const op of ['archive', 'remove'] as const) if (Array.isArray(ops[op])) ops[op].forEach((id, i) => {
    if (!cancelled.has(id)) push(op, i, id, history?.get(op + ':' + i));
  });
  return rows;
}

export function lifeDraft(d: LifeDetailAdd) {
  return { subject: lifeDetailSubject(d), text: d.text, topics: d.topics?.join('、') ?? '',
    anchors: d.anchors?.join('、') ?? '', until: d.until ?? '' };
}
type Draft = ReturnType<typeof lifeDraft>;

export function changeLife(ops: Ops, row: Row, draft: Draft | null): Ops {
  const next = { ...ops };
  const { op, index, id, detail } = row;
  if (!draft) {
    // 新增序号是后续楼层引用的一部分。沿用同楼 remove，禁止 splice 新增数组。
    if (op === 'add') next.remove = [...(ops.remove ?? []), id];
    else {
      const items = next[op]!.slice();
      items.splice(index, 1);
      if (!items.length) delete next[op];
      else if (op === 'update') next.update = items as Ops['update'];
      else next[op] = items as string[];
    }
    return next;
  }
  if (!detail || (op !== 'add' && op !== 'update')) throw Error('这条记录只能撤销');
  if (!draft.text.trim() || !draft.subject.trim()) throw Error('请填写所属人物和内容');
  // 更新只写实际改动的字段，不能把旧楼继承的内容全部固化到补丁中。
  const before = lifeDraft(detail), patch: Partial<LifeDetailAdd> = {};
  for (const field of ['text', 'subject', 'until'] as const) {
    if (draft[field].trim() !== before[field]) patch[field] = draft[field].trim();
  }
  for (const field of ['topics', 'anchors'] as const) {
    if (draft[field] === before[field]) continue;
    const list = draft[field].split(/[/、,，\n]/).map(s => s.trim()).filter(Boolean);
    if (list.length > (field === 'topics' ? 3 : 5)) throw Error('主题最多 3 个，关键词最多 5 个');
    patch[field] = list;
  }
  if (!Object.keys(patch).length) return ops;
  if (op === 'add') {
    next.add = ops.add!.slice();
    const edited = { ...next.add[index], ...patch };
    if (!edited.until) delete edited.until;
    next.add[index] = edited;
  } else {
    next.update = ops.update!.slice();
    next.update[index] = { ...next.update[index], ...patch };
  }
  return next;
}
