/** Human membership editing. No host writes, model calls or source-body reads. */
import { Library } from './db';
import { deleteEventRows, eventView, type EventCard, type EventView } from './events';
import { check, row, type Branch, type CapturedView, type EventChain, type EventRevision, type Membership } from './model';
import { statuses, type MemoryStatus } from './canonical';

export interface MembershipHint {
    id: string;
    title: string;
    archived: boolean;
    needsReview: boolean;
}
export type MembershipProjection = Map<string, MembershipHint[]>;
/** Retained links remain visible even when an overview/source needs review. */
export function membershipProjection(view: CapturedView, cards: EventCard[]): MembershipProjection {
    const result: MembershipProjection = new Map();
    const memories = new Map(view.memories.map(m => [m.id, m]));
    for (const card of cards) for (const member of card.members) {
        const memory = memories.get(member.memory);
        if (!memory || memory.level !== 0) continue;
        const list = result.get(memory.hostId) ?? [];
        if (!list.some(item => item.id === card.chain.id)) list.push({ id: card.chain.id, title: card.meta.title,
            archived: !!card.chain.archived, needsReview: !!card.needsReview || !!card.blocked });
        result.set(memory.hostId, list);
    }
    return result;
}
export type MemberAction = 'split' | 'move' | 'copy' | 'merge' | 'unlink';
export interface MembershipRequest {
    /** Replace is single-summary only. Chain actions never replace unrelated links. */
    mode: 'replace' | 'add' | MemberAction;
    sourceIds?: string[];
    memories: string[];
    eventIds: string[];
    newTitle?: string;
    /** Explicit compound-edit confirmation retains prose for the changed membership only. */
    retainOverview?: boolean;
}
export interface MembershipResult { added: number; removed: number; already: number; created: string | null }
export async function saveMemberships(lib: Library, view: CapturedView, request: MembershipRequest,
    guard: () => boolean = () => true,
    preview?: { projection: EventView; version: number; lib: Library; view: CapturedView }): Promise<MembershipResult> {
    const keys = [...new Set(request.memories)], targets = new Set(request.eventIds);
    const sources = new Set(request.sourceIds), mode = request.mode;
    const managing = mode !== 'add' && mode !== 'replace';
    check(keys.length > 0, '请先选择摘要');
    const title = request.newTitle?.trim();
    check(request.newTitle === undefined || !!title && title.length <= 300, '事件链名称需为1至300字');
    if (managing) {
        check(['move','copy','split','merge','unlink'].includes(mode), '无效的成员操作');
        check(mode === 'merge' ? sources.size > 0 : sources.size === 1, '请选择来源事件链');
        check(mode === 'split' ? !!title && !targets.size : !title && targets.size === (mode === 'unlink' ? 0 : 1), '请核对目标链或新链名称');
        check([...sources].every(id => !targets.has(id)), '来源和目标不能是同一条链');
    } else {
        check(!sources.size && (mode === 'add' || keys.length === 1), '一次只修改一条摘要的完整关联');
        check(mode !== 'add' || targets.size + (title ? 1 : 0) === 1, '批量加入请选择一条目标链');
    }
    const byId = new Map(view.memories.map(memory => [memory.id, memory]));
    const selected = keys.map(id => byId.get(id));
    check(selected.every(m => m && m.level === 0 && !m.seed && m.story === view.branch.story && m.branch === view.branch.id), '摘要不属于当前分支或不是逐楼摘要');
    check(new Set(selected.map(m => m!.owner)).size === keys.length, '摘要身份重复，请刷新');
    // Reuse only the exact editor capture. The write transaction still checks the
    // durable branch epoch, head and selection, including changes from other tabs.
    const projection = preview?.lib === lib && preview.view === view && preview.version === lib.changes.version
        ? preview.projection
        : mode === 'add' && !targets.size
            ? { cards: [], validity: await statuses(lib, view) }
            : await eventView(lib, view, false, mode === 'add' ? [...targets][0] : undefined);
    const cards = new Map(projection.cards.map(card => [card.chain.id, card]));
    check([...targets, ...sources].every(id => cards.has(id)), '事件不存在或不属于当前分支');
    const changes: { card: EventCard | null; adds: string[]; removes: string[] }[] = [];
    const kinds = new Map<string, Membership['kind']>();
    let already = 0;
    if (managing) {
        const union = new Set<string>();
        for (const source of sources) {
            const card = cards.get(source)!;
            const members = new Set(card.members.map(m => m.memory));
            for (const { memory, kind } of card.members) {
                if (kind === 'progress' || !kinds.has(memory)) kinds.set(memory, kind);
            }
            if (mode === 'merge') {
                check(members.size, '来源链没有成员，请重新选择');
                members.forEach(id => union.add(id));
            } else check(keys.every(id => members.has(id)), '摘要已不在来源链中，请重新打开');
            if (mode !== 'copy') changes.push({ card, adds: [], removes: mode === 'merge' ? [...members] : keys });
        }
        if (mode === 'merge') check(union.size === keys.length && keys.every(id => union.has(id)), '合并范围不完整，请重新选择来源链');
        if (mode !== 'unlink') check(keys.every(id => projection.validity.get(id) === 'valid'), '来源有无效摘要，请先审核或解除关联');
    }
    for (const card of mode === 'replace' ? projection.cards : [...targets].map(id => cards.get(id)!)) {
        const members = new Set(card.members.map(m => m.memory));
        const adds = targets.has(card.chain.id) ? keys.filter(id => !members.has(id)) : [];
        const removes = mode === 'replace' && !targets.has(card.chain.id) ? keys.filter(id => members.has(id)) : [];
        if (targets.has(card.chain.id)) already += keys.length - adds.length;
        // Even an entirely duplicate merge must verify that its destination
        // still exists in the same transaction before deleting any sources.
        if (adds.length || removes.length || mode === 'merge') changes.push({ card, adds, removes });
    }
    if (title) changes.push({ card: null, adds: keys, removes: [] });
    for (const change of changes) check(change.adds.every(id => projection.validity.get(id) === 'valid'), '请先审核来源摘要；无效摘要只能解除已有关联');
    const stores = ['branches', 'event_chains', 'event_revisions', 'event_memberships'] as const;
    return lib.transaction(mode === 'merge' ? [...stores, 'event_progress'] : stores, 'readwrite', async tx => {
        const branch = await tx.get<Branch>('branches', view.branch.id);
        check(guard() && branch && branch.story === view.branch.story && branch.epoch === view.branch.epoch &&
            branch.head === view.branch.head && branch.view === view.branch.view && view.snapshot.id === branch.head && view.cutoff === view.snapshot.length,
            '聊天、摘要或事件已改变，请重新打开');
        const result: MembershipResult = { added: 0, removed: 0, already, created: null };
        if (!changes.length) return result;
        branch.epoch++;
        for (const change of changes) {
            let eventId = change.card?.chain.id;
            if (eventId) {
                const chain = await tx.get<EventChain>('event_chains', eventId);
                check(chain?.branch === branch.id && chain.story === branch.story, '事件已删除或不属于当前分支');
                if (mode === 'merge' && sources.has(eventId)) {
                    check(!!chain.archived === !!change.card?.chain.archived, '来源链归档状态已改变，请重新核对');
                    await deleteEventRows(tx, eventId);
                    result.removed += change.removes.length;
                    continue;
                }
                if (!change.adds.length && !change.removes.length) continue;
            } else {
                eventId = row('ev').id;
                await tx.add('event_chains', { id: eventId, schema: 1, story: branch.story, branch: branch.id, created: Date.now() } as EventChain);
                result.created = eventId;
            }
            const base = { story: branch.story, branch: branch.id, owner: eventId, snapshot: view.snapshot.id, cutoff: view.cutoff, epoch: branch.epoch };
            const meta = change.card?.meta;
            const removed = new Set(change.removes);
            const retained = request.mode === 'replace' && request.retainOverview && meta?.overview
                ? { refs: meta.refs.filter(id => !removed.has(id)),
                    summarized: [...new Set([...(meta.summarized ?? []).filter(id => !removed.has(id)), ...change.adds])],
                    ...(meta.latestProgress && removed.has(meta.latestProgress.memory) ? { latestProgress: null } : {}) } : {};
            await tx.add('event_revisions', { ...(meta ?? { eventSchema: 2, title, status: 'open', keywords: [], overview: '', summarized: [], refs: [], latestProgress: null }),
                ...retained, ...row('er'), ...base, created: Date.now() } as EventRevision);
            for (const [active, ids] of [[true, change.adds], [false, change.removes]] as const) for (const memory of ids) {
                await tx.add('event_memberships', { ...row('link'), ...base, memory, active, kind: kinds.get(memory) ?? 'progress', origin: 'manual', locked: true } as Membership);
                if (active) result.added++; else result.removed++;
            }
        }
        check(guard(), '聊天已改变，本次关联未保存');
        await tx.put('branches', branch);
        return result;
    });
}

/** Inclusive, displayed host floors. Reject malformed/out-of-bounds input instead of silently clipping. */
export function parseFloorRanges(text: string, maxFloor: number): Set<number> | null {
    if (!text.trim()) return null;
    const floors = new Set<number>();
    for (const token of text.trim().replace(/\s*([-–—])\s*/g, '$1').split(/[,，、\s]+/)) {
        const match = /^#?(\d+)(?:\s*[-–—]\s*#?(\d+))?$/.exec(token);
        check(match, '楼层格式例如 100-150,180');
        const lo = Number(match[1]), hi = Number(match[2] ?? match[1]);
        check(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo <= hi && lo >= 0 && hi <= maxFloor, `楼层范围需在 #0 至 #${maxFloor} 内，起点不能大于终点`);
        for (let floor = lo; floor <= hi; floor++) floors.add(floor);
    }
    return floors;
}

/**
 * Materialize validated, generated summary eventIds as ordinary AI memberships.
 * Only current confirmed leaf revisions qualify; missing/reviewed/blocked events
 * and stale sources cannot be promoted. No network/model calls or host writes.
 * Transactionally advancing the branch epoch makes retries idempotent.
 */
export async function syncGeneratedEventMemberships(lib: Library, view: CapturedView,
    guard: () => boolean = () => true, checkedValidity?: Map<string, MemoryStatus>): Promise<boolean> {
    const candidates = view.memories.filter(m => m.level === 0 && !m.seed && m.tags?.eventIds?.length);
    if (!candidates.length) return false;
    const validity = checkedValidity ?? await statuses(lib, view);
    const leaves = candidates.filter(m => validity.get(m.id) === 'valid');
    if (!leaves.length) return false;
    // Invert summary tags once. Large stories must not scan every leaf for every chain.
    const tagged = new Map<string, string[]>();
    for (const leaf of leaves) for (const id of leaf.tags!.eventIds) {
        const ids = tagged.get(id) ?? [];
        ids.push(leaf.id);
        tagged.set(id, ids);
    }
    const { cards } = await eventView(lib, view, false, undefined, false, { validity });
    const pending = new Map<string, { card: EventCard; memories: string[] }>();
    for (const card of cards) {
        if (card.blocked || card.needsReview) continue;
        const candidates = tagged.get(card.chain.id);
        if (!candidates?.length) continue;
        const owned = new Set(card.members.map(m => m.memory));
        const removed = new Set(card.removedMembers?.filter(m => m.locked).map(m => m.memory));
        const ids = candidates.filter(id => !owned.has(id) && !removed.has(id));
        if (ids.length) pending.set(card.chain.id, { card, memories: ids });
    }
    if (!pending.size) return false;
    return lib.transaction(['branches', 'event_chains', 'event_revisions', 'event_memberships'], 'readwrite', async tx => {
        const branch = await tx.get<Branch>('branches', view.branch.id);
        check(guard() && branch && branch.story === view.branch.story && branch.head === view.branch.head &&
            branch.view === view.branch.view && branch.epoch === view.branch.epoch &&
            view.snapshot.id === branch.head && view.cutoff === view.snapshot.length,
            '事件标签同步期间视图已改变');
        branch.epoch++;
        for (const [id, { card, memories }] of pending) {
            const chain = await tx.get<EventChain>('event_chains', id);
            check(chain?.branch === branch.id && chain.story === branch.story, '事件链已改变');
            const base = { story: branch.story, branch: branch.id, owner: id,
                snapshot: view.snapshot.id, cutoff: view.cutoff, epoch: branch.epoch };
            await tx.add('event_revisions', { ...card.meta, ...row('er'), ...base, created: Date.now() } as EventRevision);
            for (const memory of memories) await tx.add('event_memberships', {
                ...row('link'), ...base, memory, kind: 'progress', origin: 'ai', locked: false, active: true,
            } as Membership);
        }
        check(guard(), '事件标签同步期间聊天已改变');
        await tx.put('branches', branch);
        return true;
    });
}
