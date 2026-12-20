import type { MemLifeDetail, StoredDelta } from './types';

type LifeDetailsDelta = NonNullable<StoredDelta['lifeDetails']>;
type LifeDetailAdd = NonNullable<LifeDetailsDelta['add']>[number];
type LifeDetailUpdate = NonNullable<LifeDetailsDelta['update']>[number];

export interface MergeLifeDetailsOptions {
  /** 当前目标叶子 id，用于识别该叶子 add 数组生成的稳定 id。 */
  leafId?: string;
  /** 重放到目标叶子之前的生活档案，用于恢复更早叶子中被本叶删除的同文案条目。 */
  existingDetails?: MemLifeDetail[];
}

export function normalizeLifeDetailText(text: string): string {
  return text.trim().toLowerCase().replace(/[，。！？!?、；;：:\s]+$/u, '');
}

/** 旧档案原本仅记录主角;缺主语时沿用旧语义,不从正文猜角色。 */
export function lifeDetailSubject(detail: { subject?: string }): string {
  return detail.subject?.trim() || 'user';
}

/** 同一句偏好属于不同人物时必须各自保留。 */
export function sameLifeDetail(a: { subject?: string; text: string }, b: { subject?: string; text: string }): boolean {
  return lifeDetailSubject(a).toLowerCase() === lifeDetailSubject(b).toLowerCase()
    && normalizeLifeDetailText(a.text) === normalizeLifeDetailText(b.text);
}

/** 页面/副 API/主模型注入共用:每一条都明确标出是谁的,不依赖段落标题猜主语。 */
export function fmtLifeDetail(detail: { subject?: string; text: string }, userName = '主角'): string {
  const subject = lifeDetailSubject(detail);
  return `${subject === 'user' ? userName : subject}：${detail.text}`;
}

function upsertUpdate(out: LifeDetailsDelta, update: LifeDetailUpdate): void {
  const updates = (out.update ??= []);
  const index = updates.findIndex(existing => existing.id === update.id);
  if (index >= 0) updates[index] = { ...updates[index], ...update };
  else updates.push(update);
}

function sameLeafAddIndex(id: string, leafId?: string): number | null {
  if (!leafId) return null;
  const prefix = `detail:${leafId}#`;
  if (!id.startsWith(prefix)) return null;
  const index = Number(id.slice(prefix.length));
  return Number.isInteger(index) && index >= 0 ? index : null;
}

function effectiveRemovedDetail(
  out: LifeDetailsDelta,
  id: string,
  options: MergeLifeDetailsOptions,
): LifeDetailAdd | undefined {
  const sameLeafIndex = sameLeafAddIndex(id, options.leafId);
  const base = sameLeafIndex === null
    ? options.existingDetails?.find(detail => detail.id === id)
    : out.add?.[sameLeafIndex];
  const update = out.update?.find(entry => entry.id === id);
  return base ? { ...base, ...update } : undefined;
}

function reviveRemovedDetail(
  out: LifeDetailsDelta,
  add: LifeDetailAdd,
  options: MergeLifeDetailsOptions,
): boolean {
  const id = out.remove?.find(removedId => {
    const detail = effectiveRemovedDetail(out, removedId, options);
    return !!detail && sameLifeDetail(detail, add);
  });
  if (!id) return false;

  out.remove = out.remove?.filter(existing => existing !== id);
  if (!out.remove?.length) delete out.remove;
  out.archive = out.archive?.filter(existing => existing !== id);
  if (!out.archive?.length) delete out.archive;

  const sameLeafIndex = sameLeafAddIndex(id, options.leafId);
  if (sameLeafIndex !== null && out.add?.[sameLeafIndex]) {
    // 原条目由本叶 add 产生：原位替换，稳定 id 与后续 add 序号都不变。
    out.add[sameLeafIndex] = add;
    if (out.update) {
      out.update = out.update.filter(existing => existing.id !== id);
      if (!out.update.length) delete out.update;
    }
  } else {
    // 原条目来自更早叶子：撤销删除，并用完整补丁恢复成一次全新的 active 手动记录。
    upsertUpdate(out, {
      id,
      text: add.text,
      ...(add.subject ? { subject: add.subject } : {}),
      topics: add.topics ?? [],
      anchors: add.anchors ?? [],
      until: add.until ?? '',
      tier: 'active',
    });
  }
  return true;
}

/**
 * 把一段生活小档案手动操作合并进叶子 delta。
 * update 按 id 压成 last-write-wins；add 不做裁剪，因为条目稳定 id 依赖 add 数组序号。
 */
export function mergeLifeDetailsOp(
  target: StoredDelta,
  incoming: StoredDelta['lifeDetails'],
  options: MergeLifeDetailsOptions = {},
): boolean {
  if (!incoming) return false;
  const hasOps = !!(
    incoming.add?.length
    || incoming.update?.length
    || incoming.archive?.length
    || incoming.remove?.length
  );
  if (!hasOps) return false;

  const out: LifeDetailsDelta = (target.lifeDetails ??= {});

  for (const add of incoming.add ?? []) {
    if (!reviveRemovedDetail(out, add, options)) (out.add ??= []).push(add);
  }

  for (const update of incoming.update ?? []) {
    upsertUpdate(out, update);

    // 手动切换层级必须覆盖同一叶子里 AI 先前给出的 archive 指令。
    if (update.tier && out.archive) {
      out.archive = out.archive.filter(id => id !== update.id);
      if (!out.archive.length) delete out.archive;
    }
  }

  for (const id of incoming.archive ?? []) {
    out.archive = [...(out.archive ?? []).filter(existing => existing !== id), id];
  }

  for (const id of incoming.remove ?? []) {
    out.remove = [...(out.remove ?? []).filter(existing => existing !== id), id];
  }

  return true;
}

export function detailId(leafId: string, addIndex: number): string {
  return `detail:${leafId}#${addIndex}`;
}

// 只保存本次派生中实际更新、沉降或移除的行。旧楼不能借用之后才出现的人名或内容。
export type LifeHistory = WeakMap<LifeDetailsDelta, Map<string, MemLifeDetail>>;
const detailKey = (d: LifeDetailAdd) => JSON.stringify([lifeDetailSubject(d).toLowerCase(), normalizeLifeDetailText(d.text)]);

/** 整体重放和只改生活档案共用。按 id 查更新，按人物和规范化文本查重复。 */
export class LifeReplay {
  readonly rows = new Map<string, MemLifeDetail>();
  private matches = new Map<string, MemLifeDetail[]>();
  private order = new Map<MemLifeDetail, number>();
  constructor(private history?: LifeHistory) {}

  // 更新可让两条不同记录变成同文，仍按原创建顺序向第一条合并。仅调整同文的小组。
  private unlink(key: string, d: MemLifeDetail) {
    const rows = this.matches.get(key)!;
    if (rows.length === 1) this.matches.delete(key);
    else rows.splice(rows.indexOf(d), 1);
  }

  apply(raw: LifeDetailsDelta, ops: LifeDetailsDelta, leafId: string, createdAt: number, time: string) {
    const remember = (key: string, d: MemLifeDetail) => {
      if (!this.history) return;
      let records = this.history.get(raw);
      if (!records) this.history.set(raw, records = new Map());
      records.set(key, { ...d });
    };
    const removed = new Set(ops.remove);
    ops.add?.forEach((add, i) => {
      const id = detailId(leafId, i);
      // 本楼已撤销的新增保留序号，但不能把主题、锚点或时效合并给更早的同文记录。
      if (removed.has(id)) return;
      const key = detailKey(add), dup = this.matches.get(key)?.[0];
      if (dup) {
        if (add.topics?.length) dup.topics = add.topics;
        if (add.anchors?.length) dup.anchors = add.anchors;
        if (add.until) dup.until = add.until;
        return;
      }
      const d: MemLifeDetail = { id, subject: lifeDetailSubject(add), text: add.text,
        topics: add.topics ?? [], anchors: add.anchors ?? [], tier: 'active', until: add.until,
        createdTime: time || undefined, createdAt };
      this.rows.set(id, d);
      this.order.set(d, this.order.size);
      this.matches.set(key, [d]);
    });
    ops.update?.forEach((patch, i) => {
      const d = this.rows.get(patch.id);
      if (!d) return;
      const before = detailKey(d);
      Object.assign(d, patch);
      if (patch.until === '') d.until = undefined;
      const after = detailKey(d);
      if (before !== after) {
        this.unlink(before, d);
        const group = this.matches.get(after);
        if (!group) this.matches.set(after, [d]);
        else {
          group.push(d);
          group.sort((a, b) => this.order.get(a)! - this.order.get(b)!);
        }
      }
      remember('update:' + i, d);
    });
    ops.archive?.forEach((id, i) => {
      const d = this.rows.get(id);
      if (d) { d.tier = 'archive'; remember('archive:' + i, d); }
    });
    ops.remove?.forEach((id, i) => {
      const d = this.rows.get(id);
      if (!d) return;
      remember('remove:' + i, d);
      this.rows.delete(id);
      this.unlink(detailKey(d), d);
    });
  }
}
