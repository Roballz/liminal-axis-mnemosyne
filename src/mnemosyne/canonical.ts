import { restoreRetiredHigher, retiredHigherHashes } from './higher-summary-confirmation';
import { RECOVERED_MANUAL_PREFIX } from './stored-source-prefix';
import { resolveMemoryFamilies } from './memory-families';
import { readSource, snapshotVariants, retireCurrentBodies } from './current-body';
import { ensureTableHistory, reconcileTableHistory, inheritTableHistory, rebaseTableAnnotations } from './table-history';
import { eventView } from './events';
import { unlinkDeletedEventSources, eventSourcesChecked } from './event-source-sync';
import { inheritForkMemory } from './fork-memory';
import type { SummaryTags } from '@/memory/contextTags';
import { sourceRefMatches, sourceRefsMatch } from './source-equivalence';
import { sourcePrefixes } from './source-prefixes';
import { reviewMatchesMemory, sameSourceMessages } from './review-source-integrity';
import { observationHashes } from './observation-hashes';
import { publishMemoryView } from './memory-selections';
import { retireSupersededSummaries, retireAbandonedTableHistory, rebindEditedEventSources, retireEventDependencies } from './summary-retention';
import { sameNarrativeRevision } from './memory-equivalence';
import { localSummaryFallback, ownSummarySources, summaryDependencies } from './summary-applicability';
export { sameNarrativeRevision } from './memory-equivalence';
import { Library, Transaction } from './db';
import {
    STORES,
    row,
    check,
    equal,
    fingerprint,
    type Branch,
    type Binding,
    type Mapping,
    type SourceRef,
    type Revision,
    type Snapshot,
    type Block,
    type Memory,
    type MemoryRevision,
    type MemoryView,
    type Review,
    type CapturedView,
    type CurrentRevision,
    type SourceBody,
} from './model';
export interface HostMessage {
    key: string;
    role: Revision['role'];
    content: string;
    swipe: number;
    excluded?: boolean;
    editedFrom?: ReadonlySet<string>; // Native editor before-text, transient and never persisted.
}
export interface HostMemory {
    tags?: SummaryTags;
    hostId: string;
    content: string;
    level: number;
    anchorKey: string | null;
    children: string[];
    storyTime: string;
    seed: boolean;
    enabled: boolean;
    private?: boolean;
    // Only recorded generation evidence may populate these, never guessed from a display floor.
    inputRefs?: SourceRef[];
    coverage?: SourceRef[];
    declaration?: string;
    generatedSidecar?: boolean;
    basisSnapshot?: string;
    generationKey?: number;
    manualEdit?: boolean;
}
/** A high summary with recorded children depends on those children, not the entire chat tail. */
export const dependencyOnly = (m: MemoryRevision) => m.level > 0 && !m.anchor && !m.inputRefs.length && !!m.dependencies.length;
export async function summarySources(tx: Transaction, memory: MemoryRevision): Promise<SourceRef[]> {
    check(!memory.sourceRecovery, '旧核心包缺少这条摘要的生成来源；请核对当前正文后手动确认或重新生成，不可直接保留');
    if (memory.inputRefs.length) return memory.inputRefs;
    if (dependencyOnly(memory)) return [];
    const snapshot = await tx.get<Snapshot>('history_snapshots', memory.basis);
    check(snapshot, '摘要基线缺失');
    const refs = await snapshotRefs(tx, snapshot);
    return memory.anchor ? refs.slice(0, refs.findIndex(r => r.message === memory.anchor) + 1) : refs;
}
export interface HostObservation {
    scope: string;
    messages: HostMessage[];
    memories: HostMemory[];
}
// Only immutable strings survive between transactions. A different writer,
// branch or activation invalidates the shortcut before any database row is reused.
interface SyncEvidence {
    stamp: number;
    scope: string;
    bodies: Map<string, string>;
    tags: Map<string, { hostId: string; json?: string }>;
}
const syncEvidence = new WeakMap<Library, SyncEvidence>();

/** Hash before the write transaction: exact tag-only host edits retain all selected provenance. */
async function tagOnlyRevisions(lib: Library, observation: HostObservation) {
    const selected = await lib.transaction(['host_bindings', 'branches', 'memory_views', 'memory_revisions'], 'readonly', async tx => {
        const binding = (await tx.all<Binding>('host_bindings')).find(b => !b.detached && b.scope === observation.scope);
        const branch = binding && await tx.get<Branch>('branches', binding.branch);
        const selection = branch?.view && await tx.get<MemoryView>('memory_views', branch.view);
        if (!selection) return [];
        const prior = syncEvidence.get(lib);
        const warm = prior?.scope === observation.scope && prior.stamp === await tx.writeStamp() ? prior : undefined;
        const hosts = new Map(observation.memories.map(host => [host.hostId, host]));
        const ids = Object.values(selection.selections).filter(id => {
            const saved = warm?.tags.get(id);
            return !saved || saved.json !== JSON.stringify(hosts.get(saved.hostId)?.tags);
        });
        return Promise.all(ids.map(id => tx.get<MemoryRevision>('memory_revisions', id)));
    });
    const byHost = new Map(selected.filter((m): m is MemoryRevision => !!m).map(m => [m.hostId, m]));
    const matches = await Promise.all(observation.memories.map(async host => {
        const prior = byHost.get(host.hostId);
        if (!prior || prior.level !== 0 || equal(prior.tags, host.tags)) return null;
        // Production observations place optional tags after content. Preserve an existing slot,
        // and support caller-built observations that placed that optional property at the end.
        const entries = Object.entries(host).filter(([key]) => key !== 'tags');
        const at = Object.keys(host).indexOf('tags');
        const positions = at >= 0 ? [at] : [entries.findIndex(([key]) => key === 'content') + 1, entries.length];
        const candidates = prior.tags === undefined ? [Object.fromEntries(entries)] : positions.map(position => {
            const restored = entries.slice(); restored.splice(position, 0, ['tags', prior.tags]);
            return Object.fromEntries(restored);
        });
        return (await Promise.all(candidates.map(fingerprint))).includes(prior.fingerprint) ? prior : null;
    }));
    return new Map(matches.filter((m): m is MemoryRevision => !!m).map(m => [m.hostId, m]));
}
export async function snapshotRefs(tx: Transaction, snapshot: Snapshot): Promise<SourceRef[]> {
    const refs: SourceRef[] = [];
    for (const key of snapshot.blocks) {
        const block = await tx.get<Block>('manifest_blocks', key);
        check(block, '缺少历史清单块');
        refs.push(...block.entries);
    }
    check(refs.length === snapshot.length, '历史清单计数错误');
    return refs;
}
async function publishSnapshot(tx: Transaction, branch: Branch, refs: SourceRef[], variants?: number[], before?: {
    snapshot?: Snapshot; refs: SourceRef[]; variants: number[];
}): Promise<Snapshot> {
    const prior = before ? before.snapshot : branch.head ? await tx.get<Snapshot>('history_snapshots', branch.head) : undefined;
    const old = before ? before.refs : prior ? await snapshotRefs(tx, prior) : [];
    const oldVariants = before ? before.variants : prior ? await snapshotVariants(tx, prior) : [];
    const nextVariants = variants ?? Array(refs.length).fill(0);
    if (prior && equal(old, refs) && equal(oldVariants, nextVariants)) return prior;
    if (prior && prior.snapshotSchema !== 2 && !branch.legacyHead) branch.legacyHead = prior.id;
    const blocks: string[] = [];
    // Reuse unchanged 128-reference blocks; appends do not copy entire histories.
    for (let offset = 0; offset < refs.length; offset += 128) {
        const entries = refs.slice(offset, offset + 128);
        if (prior?.snapshotSchema === 2 && equal(entries, old.slice(offset, offset + 128)) &&
            equal(nextVariants.slice(offset, offset + 128), oldVariants.slice(offset, offset + 128))) blocks.push(prior.blocks[offset / 128]);
        else {
            const block: Block = { ...row('hm'), story: branch.story, owner: `current:${branch.id}`, entries, variants: nextVariants.slice(offset, offset + 128) };
            await tx.add('manifest_blocks', block);
            blocks.push(block.id);
        }
    }
    const snapshot: Snapshot = {
        ...row('hs'),
        story: branch.story,
        branch: branch.id,
        snapshotSchema: 2,
        owner: `current:${branch.id}`,
        previous: null,
        blocks,
        length: refs.length,
        created: Date.now(),

    };
    await tx.add('history_snapshots', snapshot);
    return snapshot;
}
export async function synchronize(lib: Library, observation: HostObservation, baseline?: { branch?: Branch; binding?: Binding; retireHistory?: boolean; isCurrent(): boolean },
    onCaptured?: (view: CapturedView, stamp: number) => void): Promise<Branch> {
    check(
        observation.scope && new Set(observation.messages.map((m) => m.key)).size === observation.messages.length,
        '消息映射身份重复，需要人工核对',
    );
    const { hashes, bodyHashes, memoryHashes, generationHashes } = await observationHashes(lib, observation);
    const generationByHost = new Map(observation.memories.map((memory, i) => [memory.hostId, generationHashes[i]]));
    const tagUpdates = await tagOnlyRevisions(lib, observation);
    let removedEventSources = new Set<string>();
    let captured: CapturedView | undefined;
    let committedStamp = 0;
    let rememberFamilies: (() => void) | undefined;
    const synchronized = await lib.transaction(STORES, 'readwrite', async (tx) => {
        if (baseline?.branch) {
            const live = await tx.get<Branch>('branches', baseline.branch.id);
            check(live && live.head === baseline.branch.head && live.view === baseline.branch.view &&
                live.epoch === baseline.branch.epoch && baseline.isCurrent(), '归档校验后档案或聊天已变化，请重试');
        }
        const bindings = await tx.all<Binding>('host_bindings');
        let binding = bindings.find((b) => !b.detached && b.scope === observation.scope);
        if (baseline) check(JSON.stringify(binding) === JSON.stringify(baseline.binding),
            '归档校验后绑定已变化，未应用删除');
        let branch: Branch;
        if (!binding) {
            const story = { ...row('st'), created: Date.now() };
            branch = { ...row('br'), story: story.id, head: '', view: '', epoch: 0, fork: null };
            binding = {
                ...row('hb'),
                story: story.id,
                branch: branch.id,
                scope: observation.scope,
                generation: 1,
                intent: 'new_story',
            };
            await tx.add('stories', story);
            await tx.add('host_bindings', binding);
        } else {
            const existing = await tx.get<Branch>('branches', binding.branch);
            check(existing, '绑定分支丢失');
            branch = existing;
        }
        const maps = await tx.all<Mapping>('message_mappings', 'owner', binding.id);
        const mappings = new Map(maps.map((m) => [m.hostKey, m]));
        const priorSnapshot = branch.head ? await tx.get<Snapshot>('history_snapshots', branch.head) : undefined;
        const priorRefs = priorSnapshot ? await snapshotRefs(tx, priorSnapshot) : [];
        const priorVariants = priorSnapshot ? await snapshotVariants(tx, priorSnapshot) : [];
        const priorSources = new Map(
            (await Promise.all(priorRefs.map((r) => tx.get<Revision>('source_revisions', r.revision))))
                .filter((r): r is Revision => !!r)
                .map((r) => [r.owner, r]),
        );
        const refs: SourceRef[] = [];
        const replacedBodies = new Set<string>(), editedBodies = new Set<string>();
        const byHost = new Map<string, SourceRef>();
        const captureRevisions = onCaptured ? new Map<string, Revision>() : undefined;
        const writtenBodies = onCaptured ? new Map<string, string>() : undefined;
        for (let i = 0; i < observation.messages.length; i++) {
            const host = observation.messages[i];
            let mapping = mappings.get(host.key);
            if (!mapping) {
                const message = { ...row('msg'), story: branch.story };
                await tx.add('source_messages', message);
                mapping = { ...row('map'), owner: binding.id, message: message.id, hostKey: host.key };
                await tx.add('message_mappings', mapping);
            }
            let revision = priorSources.get(mapping.message);
            if (revision && (revision.bodySchema === 1
                ? revision.bodyHash !== bodyHashes[i] || revision.bodyLength !== host.content.length
                : revision.content !== host.content)) {
                replacedBodies.add(mapping.message);
                if (host.editedFrom && revision.role === host.role && priorRefs[i]?.message === mapping.message &&
                    priorVariants[i] === host.swipe) {
                    const before = revision.bodySchema === 1 ? (await tx.get<SourceBody>('source_bodies', revision.id))?.content : revision.content;
                    if (before !== undefined && host.editedFrom.has(before)) editedBodies.add(mapping.message);
                }
            }
            if (
                !revision ||
                revision.fingerprint !== hashes[i] ||
                (revision.bodySchema === 1 ? revision.bodyHash !== bodyHashes[i] || revision.bodyLength !== host.content.length : revision.content !== host.content) ||
                revision.role !== host.role
            ) {
                const history = await tx.all<Revision>('source_revisions', 'owner', mapping.message);
                revision = history.find(
                    (r) => r.story === branch.story && r.owner === mapping.message && r.provenance.hostKey === host.key &&
                        r.fingerprint === hashes[i] && r.role === host.role && (r.bodySchema === 1
                            ? r.bodyHash === bodyHashes[i] && r.bodyLength === host.content.length : r.content === host.content),
                );
            }
            if (!revision) {
                revision = {
                    ...row('rev'),
                    story: branch.story,
                    owner: mapping.message,
                    role: host.role,
                    bodySchema: 1,
                    bodyHash: bodyHashes[i],
                    bodyLength: host.content.length,
                    fingerprint: hashes[i],
                    provenance: { binding: binding.id, hostKey: host.key, index: i, swipe: host.swipe },
                };
                await tx.add('source_revisions', revision);
            }
            if (revision.bodySchema === 1 && priorSources.get(mapping.message)?.id !== revision.id) {
                await tx.put('source_bodies', { id: revision.id, schema: 1,
                    story: branch.story, owner: mapping.message, content: host.content } as SourceBody);
                writtenBodies?.set(revision.id, host.content);
            }
            captureRevisions?.set(revision.id, revision);
            const ref = { message: mapping.message, revision: revision.id };
            refs.push(ref);
            byHost.set(host.key, ref);
        }
        const oldHead = branch.head;
        if (oldHead) await ensureTableHistory(tx, branch);
        const oldTableHead = branch.tableHead;
        const variants = observation.messages.map(m => m.swipe);
        const snapshot = await publishSnapshot(tx, branch, refs, variants,
            { snapshot: priorSnapshot, refs: priorRefs, variants: priorVariants });
        branch.head = snapshot.id;
        if (!oldHead) await ensureTableHistory(tx, branch);
        else if (oldHead !== branch.head) {
            // Summary writes can add managed display annotations to a message.
            // They must not undo a user's table edits as if the story had rewound.
            const generated = new Map(observation.memories.filter(m => m.generatedSidecar && m.anchorKey)
                .map(m => [m.anchorKey!, m]));
            const strip = (text: string) => text.replace(/\n?<bbs_(items|vars)>[\s\S]*?<\/bbs_\1>/g, '').trimEnd();
            let annotationsOnly = priorRefs.length <= refs.length, changed = false;
            for (let i = 0; annotationsOnly && i < priorRefs.length; i++) {
                const old = priorRefs[i], next = refs[i];
                if (old.message !== next.message || priorVariants[i] !== variants[i]) { annotationsOnly = false; break; }
                if (old.revision === next.revision) continue;
                changed = true;
                const host = observation.messages[i], evidence = generated.get(host.key);
                const source = evidence?.inputRefs?.some(r => equal(r, old)) ? await readSource(tx, old.revision) : undefined;
                annotationsOnly = !!source && source.role === host.role && strip(source.content) === strip(host.content);
            }
            if (!(annotationsOnly && changed && await rebaseTableAnnotations(tx, branch, priorRefs, refs, priorVariants)))
                await reconcileTableHistory(tx, branch, refs, variants);
        }
        const families = await tx.all<Memory>('memories', 'owner', binding.id);
        const previous = branch.view ? await tx.get<MemoryView>('memory_views', branch.view) : undefined;
        const selectedMemories = new Map(
            (
                await Promise.all(
                    Object.values(previous?.selections ?? {}).map((key) =>
                        tx.get<MemoryRevision>('memory_revisions', key),
                    ),
                )
            )
                .filter((m): m is MemoryRevision => !!m)
                .map((m) => [m.owner, m]),
        );
        const resolved = await resolveMemoryFamilies(lib, tx, branch, snapshot, refs, families, previous,
            selectedMemories, observation.memories, memoryHashes);
        const familyByHost = resolved.families;
        rememberFamilies = resolved.remember;
        const selections: Record<string, string> = {};
        const selectionRevisions = new Map<string, MemoryRevision>();
        const hostRevisions = new Map<string, string>();
        let replyPositions: Map<string, number> | undefined;
        const retiredMemories = new Set<string>(), manualReplacements = new Map<string, string>();
        const newRevisions: {
            revision: MemoryRevision;
            host: HostMemory;
        }[] = [];
        const sidecars: { revision: MemoryRevision; host: HostMemory }[] = [];
        let currentRefIndex: Map<string, SourceRef> | undefined;
        const currentRef = (message: string) => (currentRefIndex ??= new Map(refs.map(ref => [ref.message, ref]))).get(message);
        let recovered = false;
        const bases = new Map<string, Snapshot | undefined>();
        const readBasis = async (id: string) => {
            if (!bases.has(id)) bases.set(id, await tx.get<Snapshot>('history_snapshots', id));
            return bases.get(id);
        };
        for (const [i, item] of observation.memories.entries()) {
            let host = item;
            let family = familyByHost.get(host.hostId);
            if (!family) {
                family = { ...row('mem'), story: branch.story, owner: binding.id, hostId: host.hostId };
                await tx.add('memories', family);
                families.push(family);
                familyByHost.set(host.hostId, family);
            }
            if (family.retiredFingerprint === memoryHashes[i] || family.retiredGenerationFingerprint === generationHashes[i]) {
                // A cleanup of an older package knows only its old full digest.
                // Upgrade that marker on the first matching host observation.
                if (family.retiredGenerationFingerprint !== generationHashes[i])
                    await tx.put('memories', { ...family, retiredGenerationFingerprint: generationHashes[i] } as Memory);
                continue;
            }
            let revision = selectedMemories.get(family.id);
            if (revision && revision.fingerprint !== memoryHashes[i] && tagUpdates.get(host.hostId)?.id === revision.id) {
                // Prefer the exact selected provenance over an older same-host-fingerprint row.
                // Retagging back must not randomly select the original quarantined revision.
                revision = undefined;
            } else if (!revision || revision.fingerprint !== memoryHashes[i]) {
                const revisions = await tx.all<MemoryRevision>('memory_revisions', 'owner', family.id);
                revision = revisions.find((r) => r.fingerprint === memoryHashes[i]);
            }
            if (!revision) {
                const dependencies = host.level > 0 ? host.children.map((c) => hostRevisions.get(c)).filter((c): c is string => !!c) : [];
                const anchor = host.anchorKey ? (byHost.get(host.anchorKey)?.message ?? null) : null;
                revision = {
                    ...row('mr'),
                    story: branch.story,
                    branch: branch.id,
                    owner: family.id,
                    content: host.content,
                    ...(host.tags ? { tags: host.tags } : {}),
                    fingerprint: memoryHashes[i],
                    basis: host.basisSnapshot ?? branch.head,
                    inputRefs: host.inputRefs ?? [],
                    coverage: host.coverage ?? [],
                    dependencies,
                    declaration:
                        host.declaration ??
                        '柏宝书兼容摘要：生成输入未经完整记录；基线前缀仅为适用性声明，不是生成来源。',
                    level: host.level,
                    anchor,
                    storyTime: host.storyTime,
                    recall: host.enabled,
                    visibility: host.private ? 'private' : 'public',
                    seed: host.seed,
                    hostId: host.hostId,
                };
                const prior = selectedMemories.get(family.id);
                const retagged = prior && tagUpdates.get(host.hostId)?.id === prior.id;
                if (retagged) {
                    const { tags, ...original } = prior;
                    revision = { ...original, id: revision.id, fingerprint: memoryHashes[i],
                        ...(host.tags ? { tags: host.tags } : {}) };
                }
                else if (host.manualEdit && prior && !host.inputRefs) {
                    // A manual save explicitly confirms applicability to the currently displayed
                    // prefix. It does not recreate the lost generation evidence on the old revision.
                    // L0 manual applicability already has an exact compact representation:
                    // the current immutable snapshot and the reply anchor. Keep explicit
                    // generation inputs on their own path, including real batch evidence.
                    const prefix = host.level === 0 && !!anchor && prior.anchor === anchor &&
                        (!!prior.sourceRecovery || !prior.inputRefs.length || prior.declaration === RECOVERED_MANUAL_PREFIX);
                    const sources = prefix ? [] : prior.sourceRecovery
                        ? refs.slice(0, anchor ? refs.findIndex(r => r.message === anchor) + 1 : refs.length)
                        : await summarySources(tx, prior);
                    const updated = sources.map(r => currentRef(r.message));
                    if (updated.every((r): r is SourceRef => !!r)) {
                        revision.inputRefs = updated;
                        if (prefix) revision.basis = snapshot.id;
                        revision.coverage = prior.sourceRecovery ? [] : prior.coverage.map(r => currentRef(r.message)!).filter(Boolean);
                        revision.declaration = prior.sourceRecovery
                            ? RECOVERED_MANUAL_PREFIX
                            : '人工修订摘要：以当前来源版本确认内容；原生成版本保留。';
                        // Preserve recorded dependency identities, selecting their current version below.
                        if (host.level > 0 && !host.children.length) host = { ...host, children: await Promise.all(prior.dependencies.map(async id => {
                            const dependency = await tx.get<MemoryRevision>('memory_revisions', id);
                            check(dependency, '原摘要依赖缺失');
                            return dependency.hostId;
                        })) };
                    }
                }
                // Editing tags must not silently approve a changed source or renew an old basis.
                if (prior && !equal(prior.tags, revision.tags) && sameNarrativeRevision(prior, { ...revision, basis: prior.basis }))
                    revision.basis = prior.basis;
                // Tag edits already copied the selected provenance, including intentionally
                // empty manual dependencies. Do not rebuild it from stale host generation IDs.
                if (retagged) await tx.add('memory_revisions', revision);
                else newRevisions.push({ revision, host });
            }
            if (host.basisSnapshot === revision.basis && !revision.sourceRecovery &&
                !(await readBasis(revision.basis))) {
                revision = { ...revision, sourceRecovery: { version: 1, reason: 'missing_basis', snapshot: branch.head } };
                // Newly built revisions are inserted below; existing poisoned identities are
                // repaired in place so events and historical selections keep their references.
                const pending = newRevisions.find(item => item.revision.id === revision!.id);
                if (pending) pending.revision = revision;
                else { await tx.put('memory_revisions', revision); recovered = true; }
            }
            if (!revision.sourceRecovery && revision.inputRefs.length && host.generatedSidecar &&
                equal(revision.inputRefs, host.inputRefs) && equal(revision.coverage, host.coverage ?? []) &&
                host.inputRefs?.some(ref => !equal(currentRef(ref.message), ref)) &&
                host.inputRefs.every(ref => !!currentRef(ref.message) &&
                    (ref.message === revision!.anchor || equal(currentRef(ref.message), ref))) &&
                revision.coverage.every(ref => !!currentRef(ref.message)))
                sidecars.push({ revision, host });
            const prior = selectedMemories.get(family.id);
            if (host.manualEdit && host.level === 0 && host.enabled && prior && prior.id !== revision.id &&
                prior.anchor && prior.anchor === revision.anchor && prior.hostId === host.hostId &&
                (!replacedBodies.has(prior.anchor) || editedBodies.has(prior.anchor))) {
                replyPositions ??= new Map(refs.map((ref, index) => [ref.message, index]));
                const index = replyPositions.get(prior.anchor);
                if (index !== undefined && priorRefs[index]?.message === prior.anchor && priorVariants[index] === variants[index] &&
                    observation.messages[index].role === 'assistant' && priorSources.get(prior.anchor)?.role === 'assistant')
                    manualReplacements.set(prior.id, revision.id);
            }
            selections[family.id] = revision.id;
            selectionRevisions.set(revision.id, revision);
            hostRevisions.set(host.hostId, revision.id);
        }
        for (const { revision, host } of newRevisions) {
            const children = host.level > 0 ? host.children : [];
            revision.dependencies = children
                .map((key) => hostRevisions.get(key))
                .filter((key): key is string => !!key);
            if (revision.dependencies.length !== children.length) revision.recall = false;
            await tx.add('memory_revisions', revision);
        }
        for (const { revision } of sidecars) {
            const sourceRefs = revision.inputRefs.map(ref => currentRef(ref.message)!);
            const coverage = revision.coverage.map(ref => currentRef(ref.message)!);
            const reviews = await tx.all<Review>('reviews', 'owner', revision.id);
            if (!reviews.some(r => !('disabled' in r) && r.reviewSchema === 2 &&
                equal(r.sourceRefs, sourceRefs) && equal(r.coverage, coverage) && equal(r.dependencies, revision.dependencies)))
                await tx.add('reviews', { ...row('review'), story: branch.story, branch: branch.id, owner: revision.id,
                    snapshot: branch.head, decision: 'compatible', origin: 'generated_sidecar', created: Date.now(),
                    reviewSchema: 2, sourceRefs, coverage, dependencies: revision.dependencies } as Review);
        }
        // Current-source eligibility must hold on every reconciliation: otherwise
        // host higher summaries could resurrect a deleted floor on the next append.
        // Check message identities only, never revision equality (swipes keep their
        // historical review semantics). All immutable rows/sibling views survive.
        const currentMessages = new Set(refs.map(ref => ref.message));
        // Mapping identities survive ordinary source deletion. Only their absence
        // from the head proves removal from THIS binding; declared missing-basis
        // recovery refs may never have existed locally and must remain reviewable.
        const observedMessages = new Set(maps.map(mapping => mapping.message));
        const removedMessage = (message: string) => observedMessages.has(message) && !currentMessages.has(message);
        const previousPositions = new Map(priorRefs.map((ref, index) => [ref.message, index]));
        const ownRefsById = new Map<string, readonly SourceRef[]>();
        const ownRefs = (memory: MemoryRevision) => {
            const cached = ownRefsById.get(memory.id);
            if (cached) return cached;
            const index = memory.anchor ? previousPositions.get(memory.anchor) : undefined;
            const previous = index !== undefined && index > 0 ? priorRefs[index - 1] : undefined;
            const previousUser = previous && priorSources.get(previous.message)?.role === 'user' ? previous.message : undefined;
            const sources = ownSummarySources(memory, index === undefined ? [] : priorRefs.slice(Math.max(0, index - 1), index + 1), previousUser);
            ownRefsById.set(memory.id, sources); return sources;
        };
        const rememberedRevisions = new Map<string, MemoryRevision | undefined>(selectionRevisions);
        const readMemory = async (id: string) => {
            if (!rememberedRevisions.has(id)) rememberedRevisions.set(id, await tx.get<MemoryRevision>('memory_revisions', id));
            return rememberedRevisions.get(id);
        };
        const affected = new Map<string, boolean>();
        const visiting = new Set<string>();
        const hasMissingSource = async (id: string): Promise<boolean> => {
            if (affected.has(id)) return affected.get(id)!;
            check(!visiting.has(id), '摘要依赖存在循环，删除归档已停止');
            visiting.add(id);
            const revision = await readMemory(id);
            check(revision, '删除归档的摘要依赖缺失');
            let removed = !!revision.anchor && removedMessage(revision.anchor) ||
                ownRefs(revision).some(ref => removedMessage(ref.message));
            if (!removed) for (const dependency of summaryDependencies(revision)) {
                const child = await readMemory(dependency);
                if (child && child.level >= revision.level) continue;
                if (await hasMissingSource(dependency)) { removed = true; break; }
            }
            visiting.delete(id); affected.set(id, removed); return removed;
        };
        for (const [family, id] of Object.entries(selections)) if (await hasMissingSource(id)) delete selections[family];
        for (const ref of priorRefs) if (!currentRef(ref.message)) replacedBodies.add(ref.message);
        const sourceReplaced = replacedBodies.size > 0;
        const replacedSummaries = new Set<string>();
        for (const [family, oldId] of Object.entries(previous?.selections ?? {})) {
            if (selections[family] === oldId) continue;
            const prior = selectedMemories.get(family), next = selectionRevisions.get(selections[family]);
            if (!next || prior?.content !== next.content ||
                (prior && manualReplacements.has(oldId) && !sameNarrativeRevision(prior, next))) replacedSummaries.add(oldId);
        }
        if (baseline?.retireHistory && previous && (sourceReplaced || replacedSummaries.size)) {
            // A correction affects its own turn and structural ancestors only.
            // Generation context on unrelated later leaves is not a live dependency.
            const changedTurns = new Set(replacedBodies), editedTurns = new Set<string>();
            for (let i = 0; sourceReplaced && i < refs.length; i++) {
                if (observation.messages[i].role !== 'assistant' || priorRefs[i]?.message !== refs[i].message) continue;
                const reply = refs[i].message;
                const question = i > 0 && observation.messages[i - 1].role === 'user' &&
                    priorRefs[i - 1]?.message === refs[i - 1].message ? refs[i - 1].message : undefined;
                if (question && replacedBodies.has(question)) changedTurns.add(reply);
                if (changedTurns.has(reply) && priorVariants[i] === variants[i] &&
                    (!replacedBodies.has(reply) || editedBodies.has(reply)) &&
                    (!question || !replacedBodies.has(question) || editedBodies.has(question))) editedTurns.add(reply);
            }
            const superseded = new Map<string, boolean>();
            const affectedBases = new Map<string, { first: number; positions: Map<string, number> }>();
            const replacedPrefix = async (memory: MemoryRevision) => {
                let basis = affectedBases.get(memory.basis);
                if (!basis) {
                    const saved = await readBasis(memory.basis); check(saved, '摘要基线缺失');
                    const entries = memory.basis === priorSnapshot?.id ? priorRefs
                        : memory.basis === snapshot.id ? refs : await snapshotRefs(tx, saved);
                    basis = { first: entries.findIndex(ref => replacedBodies.has(ref.message)),
                        positions: new Map(entries.map((ref, i) => [ref.message, i])) };
                    affectedBases.set(memory.basis, basis);
                }
                return basis.first >= 0 && (!memory.anchor || basis.first <= (basis.positions.get(memory.anchor) ?? -1));
            };
            const dependsOnReplacement = async (id: string): Promise<boolean> => {
                if (replacedSummaries.has(id)) return true;
                if (superseded.has(id)) return superseded.get(id)!;
                superseded.set(id, false);
                const memory = await readMemory(id);
                check(memory, '摘要依赖缺失');
                // A newly imported unresolved generation is current evidence to
                // repair, not the superseded version of this body's summary.
                if (memory.sourceRecovery && selectedMemories.get(memory.owner)?.id !== id) return false;
                let affected = !!memory.anchor && replacedBodies.has(memory.anchor) ||
                    ownRefs(memory).some(ref => replacedBodies.has(ref.message));
                // Hundreds of prefix summaries can share one basis. Build its
                // changed-floor index once instead of copying its refs per leaf.
                if (!affected && memory.level > 0 && !memory.sourceRecovery && !memory.inputRefs.length && !dependencyOnly(memory))
                    affected = await replacedPrefix(memory);
                if (!affected) for (const dependency of summaryDependencies(memory)) {
                    const child = await readMemory(dependency);
                    if (child && child.level >= memory.level) continue;
                    if (await dependsOnReplacement(dependency)) { affected = true; break; }
                }
                superseded.set(id, affected); return affected;
            };
            const states = await statusesInTransaction(tx, { branch, snapshot, refs, cutoff: refs.length,
                sourceRoles: new Map([...priorSources.values()].map(source => [source.id, source.role])),
                memories: Object.values(selections).map(id => ({ ...selectionRevisions.get(id)!, recall: true, visibility: 'public' as const })) });
            for (const [familyId, id] of Object.entries(selections)) {
                const memory = selectionRevisions.get(id)!;
                // Retire only proven replacements. Role-only repairs and unrelated
                // unresolved imported evidence are not body edits.
                if (!['needs_review', 'needs_rebuild', 'out_of_scope'].includes(states.get(id)!)) continue;
                // Keep extant ancestors reviewable until their own confirmation.
                // Deleted source identities were already removed above; a changed
                // child version alone must not hide the upper-level review step.
                if (memory.level > 0 && previous.selections[familyId] === id) continue;
                if (memory.level === 0 && memory.anchor) {
                    const prior = selectedMemories.get(familyId);
                    const retainedEdit = editedTurns.has(memory.anchor) && prior &&
                        (prior.id === id || sameNarrativeRevision(prior, memory));
                    if ((!changedTurns.has(memory.anchor) || retainedEdit) &&
                        !memory.coverage.some(ref => replacedBodies.has(ref.message) && !editedBodies.has(ref.message))) continue;
                }
                if (!await dependsOnReplacement(id)) continue;
                delete selections[familyId]; retiredMemories.add(id);
                const family = families.find(f => f.id === familyId);
                if (family) await tx.put('memories', { ...family, retiredFingerprint: memory.fingerprint,
                    retiredGenerationFingerprint: generationByHost.get(memory.hostId) } as Memory);
            }
            // A replacement may already have a fresh valid summary in this same
            // observation. Its old event evidence must retire just as on body-only edits.
            for (const [familyId, oldId] of Object.entries(previous.selections)) {
                if (selections[familyId] === oldId) continue;
                const prior = await tx.get<MemoryRevision>('memory_revisions', oldId);
                const replacement = selectionRevisions.get(selections[familyId]);
                if (prior && (!replacement || !sameNarrativeRevision(prior, replacement))) retiredMemories.add(oldId);
                if (prior && !replacement) {
                    const family = families.find(f => f.id === familyId);
                    if (family) await tx.put('memories', { ...family, retiredFingerprint: prior.fingerprint,
                        retiredGenerationFingerprint: generationByHost.get(prior.hostId) } as Memory);
                }
            }
        }
        removedEventSources = new Set([...observedMessages].filter(removedMessage));
        let eventsChanged = await unlinkDeletedEventSources(lib, tx, branch, removedEventSources, refs.length);
        if (baseline?.retireHistory && retiredMemories.size) eventsChanged = await retireEventDependencies(tx, branch, retiredMemories, refs.length,
            new Map(Object.entries(selections).map(([family, id]) => [family, selectionRevisions.get(id)!])), manualReplacements) || eventsChanged;
        let selection = previous;
        if (!previous || !equal(previous.selections, selections)) {
            const view: MemoryView = { ...row('mv'), branch: branch.id, selections };
            await publishMemoryView(tx, view, previous);
            branch.view = view.id;
            selection = view;
        }
        // Repair only this branch's summary metadata, including previously committed unselected
        // revisions. No source text is scanned, and no missing historical record is invented.
        const hostProofs = new Map<string, HostMemory[]>();
        for (const host of observation.memories) if (host.basisSnapshot) {
            // A present basis cannot require missing-basis repair. Check the small
            // snapshot record first, before looking at any historical summary rows.
            if (!(await readBasis(host.basisSnapshot))) hostProofs.set(host.hostId, [...(hostProofs.get(host.hostId) ?? []), host]);
        }
        // The physical index is exact and stays current across connections/imports.
        // No cached "repair complete" flag can hide a newly arrived old revision.
        const history = (await Promise.all([...hostProofs.keys()].map(hostId =>
            tx.all<MemoryRevision>('memory_revisions', 'branch_host', [branch.id, hostId])))).flat();
        for (const memory of history) {
            if (memory.sourceRecovery) continue;
            if (!hostProofs.get(memory.hostId)?.some(host => host.basisSnapshot === memory.basis &&
                equal(host.inputRefs ?? [], memory.inputRefs) && equal(host.coverage ?? [], memory.coverage))) continue;
            if (!bases.has(memory.basis)) bases.set(memory.basis, await tx.get<Snapshot>('history_snapshots', memory.basis));
            if (bases.get(memory.basis)) continue;
            const repaired = { ...memory,
                sourceRecovery: { version: 1, reason: 'missing_basis', snapshot: branch.head } } as MemoryRevision;
            await tx.put('memory_revisions', repaired);
            if (selectionRevisions.has(memory.id)) selectionRevisions.set(memory.id, repaired);
            recovered = true;
        }
        if (oldHead !== branch.head || previous?.id !== branch.view || recovered || eventsChanged) branch.epoch++;
        await tx.put('branches', branch);
        if (baseline?.retireHistory && (oldHead !== branch.head || previous?.id !== branch.view)) {
            if (sourceReplaced || oldTableHead !== branch.tableHead) await retireAbandonedTableHistory(tx, branch);
            if (previous?.id !== branch.view || retiredMemories.size)
                await retireSupersededSummaries(tx, branch, previous, selection!,
                    new Set([...Object.values(previous?.selections ?? {}), ...retiredMemories]));
        }
        if (oldHead !== branch.head || baseline?.retireHistory && previous?.id !== branch.view) await retireCurrentBodies(tx, branch, priorRefs, {
            refs, memories: Object.values(selection!.selections).map(id => selectionRevisions.get(id)!),
        });
        if (onCaptured) {
            // Reuse descriptors and selected revisions already read in this transaction.
            // Existing bodies are still read and validated once: host observation text
            // is not evidence that its stored payload exists or has the right identity.
            const stamp = await tx.writeStamp(), prior = syncEvidence.get(lib);
            committedStamp = stamp + 1;
            const warm = prior?.scope === observation.scope && prior.stamp === stamp ? prior.bodies : undefined;
            const sources = await Promise.all(refs.map(async ref => {
                const source = captureRevisions!.get(ref.revision)!;
                if (source.bodySchema !== 1) {
                    check(typeof source.content === 'string', '当前正文版本缺失');
                    return source as CurrentRevision;
                }
                if (writtenBodies!.has(source.id)) return { ...source, content: writtenBodies!.get(source.id)! };
                const content = warm?.get(source.id);
                if (content !== undefined) return { ...source, content };
                const body = await tx.get<SourceBody>('source_bodies', source.id);
                check(body, '当前正文版本缺失');
                check(body.owner === source.owner && body.story === source.story && body.content.length === source.bodyLength,
                    '当前正文与来源身份不一致');
                return { ...source, content: body.content };
            }));
            check(selection, '摘要视图缺失');
            captured = { branch, snapshot: { ...snapshot, variants }, refs, selection,
                sources: new Map(sources.map(source => [source.id, source])),
                memories: Object.values(selection.selections).map(id => selectionRevisions.get(id)!), cutoff: refs.length };
        }
        if (baseline) check(baseline.isCurrent(), '删除归档期间聊天已变化，本次事务回滚');
        return branch;
    });
    rememberFamilies?.();
    eventSourcesChecked(lib, synchronized, removedEventSources);
    if (captured) {
        syncEvidence.set(lib, { scope: observation.scope, stamp: committedStamp,
            bodies: new Map([...captured.sources].map(([id, source]) => [id, source.content])),
            tags: new Map(captured.memories.map(m => [m.id, { hostId: m.hostId, json: JSON.stringify(m.tags) }])) });
        onCaptured!(captured, committedStamp);
    }
    return synchronized;
}
export async function capture(
    lib: Library,
    branchId: string,
    cutoff?: number,
    snapshotId?: string,
): Promise<CapturedView> {
    return lib.transaction(STORES, 'readonly', async (tx) => {
        const branch = await tx.get<Branch>('branches', branchId);
        check(branch, '分支不存在');
        const snapshot = await tx.get<Snapshot>('history_snapshots', snapshotId ?? branch.head);
        check(snapshot && snapshot.branch === branch.id, '快照不属于该分支');
        const selection = await tx.get<MemoryView>('memory_views', branch.view);
        check(selection, '摘要视图缺失');
        const refs = await snapshotRefs(tx, snapshot);
        const length = cutoff ?? refs.length;
        check(Number.isInteger(length) && length >= 0 && length <= refs.length, '截止点无效');
        // Queue independent requests together, rather than one native IDB round-trip per record.
        const [sourceRows, memoryRows] = await Promise.all([
            Promise.all(refs.slice(0, length).map((ref) => readSource(tx, ref.revision))),
            Promise.all(
                Object.values(selection.selections).map((key) => tx.get<MemoryRevision>('memory_revisions', key)),
            ),
        ]);
        check(sourceRows.every(Boolean), snapshot.id === branch.head ? '当前正文版本缺失' : '此历史版本的正文未保留；请选择当前分支正文');
        check(memoryRows.every(Boolean), '摘要版本缺失');
        const sources = new Map(sourceRows.map((r) => [r!.id, r!]));
        const memories = memoryRows as MemoryRevision[];
        return { branch, snapshot: { ...snapshot, variants: await snapshotVariants(tx, snapshot) }, refs: refs.slice(0, length), selection, sources, memories, cutoff: length };
    });
}
export async function current(lib: Library, view: CapturedView): Promise<boolean> {
    const branch = await lib.get<Branch>('branches', view.branch.id);
    return (
        !!branch &&
        branch.head === view.branch.head &&
        branch.view === view.branch.view &&
        branch.epoch === view.branch.epoch
    );
}
export type MemoryStatus = 'valid' | 'excluded' | 'needs_review' | 'needs_rebuild' | 'out_of_scope';
type StatusView = Pick<CapturedView, 'branch' | 'snapshot' | 'cutoff' | 'refs' | 'memories'> & {
    sources?: CapturedView['sources'];
    sourceRoles?: ReadonlyMap<string, Revision['role']>;
};
export async function statuses(lib: Library, view: CapturedView): Promise<Map<string, MemoryStatus>> {
    return lib.transaction(['history_snapshots', 'manifest_blocks', 'reviews', 'memory_revisions', 'source_revisions'], 'readonly',
        tx => statusesInTransaction(tx, view));
}
/** Same validation inside synchronization's atomic snapshot; no nested IDB transaction. */
export async function statusesInTransaction(tx: Transaction, view: StatusView): Promise<Map<string, MemoryStatus>> {
        const snapshots = await Promise.all(
            [...new Set(view.memories.filter(m => !m.sourceRecovery).map((m) => m.basis))].map((key) => tx.get<Snapshot>('history_snapshots', key)),
        );
        check(snapshots.every(Boolean), '摘要基线缺失');
        const unknownBases = new Set(view.memories.filter((m) => !m.sourceRecovery &&
            (localSummaryFallback(m) || !m.inputRefs.length && !dependencyOnly(m))).map((m) => m.basis));
        const legacySnapshots = snapshots.filter((s) => unknownBases.has(s!.id));
        const blocks = await Promise.all(
            [...new Set(legacySnapshots.flatMap((s) => s!.blocks))].map((key) => tx.get<Block>('manifest_blocks', key)),
        );
        check(blocks.every(Boolean), '缺少历史清单块');
        const positions = new Map(view.refs.map((r, i) => [r.message, i]));
        const refByMessage = new Map(view.refs.map((r) => [r.message, r]));
        const bases = sourcePrefixes(view.branch, view.refs, legacySnapshots as Snapshot[], blocks as Block[]);
        const requiredLengths = new Map(view.memories.filter(m => !m.sourceRecovery && !m.inputRefs.length && !dependencyOnly(m))
            .map(m => [m.id, m.anchor ? bases.get(m.basis)!.through(m.anchor) : bases.get(m.basis)!.length]));
        const roles = new Map(view.sourceRoles);
        for (const source of view.sources?.values() ?? []) roles.set(source.id, source.role);
        const previousByMemory = new Map<string, SourceRef>();
        for (const memory of view.memories) if (!memory.sourceRecovery && localSummaryFallback(memory)) {
            const basis = bases.get(memory.basis)!, end = basis.through(memory.anchor!);
            const previous = basis.at(end - 2);
            if (previous) previousByMemory.set(memory.id, previous);
        }
        const unknownRoles = [...new Set([...previousByMemory.values()].map(ref => ref.revision))].filter(id => !roles.has(id));
        await Promise.all(unknownRoles.map(async id => {
            const source = await tx.get<Revision>('source_revisions', id);
            if (source) roles.set(id, source.role);
        }));
        const localSources = new Map<string, readonly SourceRef[]>();
        for (const memory of view.memories) {
            if (memory.sourceRecovery) continue;
            if (localSummaryFallback(memory)) {
                const basis = bases.get(memory.basis)!, end = basis.through(memory.anchor!);
                const anchor = basis.at(end - 1), previous = previousByMemory.get(memory.id);
                const preceding = previous && roles.get(previous.revision) === 'user' ? previous.message : undefined;
                localSources.set(memory.id, ownSummarySources(memory, anchor ? previous ? [previous, anchor] : [anchor] : [], preceding));
            } else if (memory.inputRefs.length || memory.coverage.length || dependencyOnly(memory)) {
                localSources.set(memory.id, ownSummarySources(memory, []));
            }
        }
        const reviews = (await tx.all<Review>('reviews', 'branch', view.branch.id)).filter(r => !('disabled' in r));
        const compatible = new Map<string, Review>();
        const selectedById = new Map(view.memories.map(m => [m.id, m]));
        const selectedByOwner = new Map(view.memories.map(m => [m.owner, m]));
        // Read each historical owner/dependency at most once for this status pass.
        // Reviews for unselected history never cause reads of their dependency trees.
        const revisions = new Map<string, MemoryRevision | undefined>(selectedById);
        const readRevisions = async (ids: Iterable<string>) => {
            const missing = [...new Set(ids)].filter(id => typeof id === 'string' && id && !revisions.has(id));
            await Promise.all(missing.map(async id => revisions.set(id, await tx.get<MemoryRevision>('memory_revisions', id))));
        };
        await readRevisions(reviews.map(r => r.owner));
        const equivalent = new Map<string, MemoryRevision | undefined>();
        const resolveSelected = (id: string) => {
            if (equivalent.has(id)) return equivalent.get(id);
            let memory = selectedById.get(id);
            if (!memory) {
                const prior = revisions.get(id);
                const selected = prior && selectedByOwner.get(prior.owner);
                if (prior && selected && sameNarrativeRevision(prior, selected)) memory = selected;
            }
            equivalent.set(id, memory);
            return memory;
        };
        const candidates = reviews.filter(review => !!resolveSelected(review.owner));
        await readRevisions([...view.memories.flatMap(m => [...summaryDependencies(m)]),
            ...candidates.flatMap(r => resolveSelected(r.owner)?.level && Array.isArray(r.dependencies) ? r.dependencies : [])]);
        // A review owner looked up above may also be a dependency; retain its cached result.
        for (const review of reviews.sort((a,b) => a.created - b.created)) {
            const memory = resolveSelected(review.owner);
            if (!memory || memory.sourceRecovery || review.story !== memory.story || review.branch !== memory.branch ||
                review.decision !== 'compatible' || !['manual', 'generated_sidecar'].includes(review.origin) ||
                !Number.isSafeInteger(review.created)) continue;
            if (review.reviewSchema !== 2) {
                if (!['reviewSchema', 'sourceRefs', 'coverage', 'dependencies'].some(key => key in review) &&
                    view.cutoff === view.snapshot.length && review.snapshot === view.snapshot.id) compatible.set(memory.id, review);
                continue;
            }
            const required = requiredLengths.get(memory.id);
            const matchesSources = (approved: readonly SourceRef[]) => required === undefined
                ? sameSourceMessages(approved, memory.inputRefs)
                : bases.get(memory.basis)!.matchesMessages(approved, required);
            if (!reviewMatchesMemory(review, memory, matchesSources, revisions)) continue;
            const sources = localSources.get(memory.id), sourceMessages = sources && new Set(sources.map(ref => ref.message));
            const approved = sourceMessages
                ? (memory.coverage.length ? review.coverage! : review.sourceRefs!).filter(ref => sourceMessages.has(ref.message))
                : review.sourceRefs!;
            if (sources && !sameSourceMessages(approved, sources)) continue;
            let last = -1, current = true;
            for (const [i, ref] of approved.entries()) {
                const position = positions.get(ref.message) ?? -1;
                if (position <= last || (!sources && required !== undefined && position !== i) ||
                    !sourceRefMatches(view.branch, ref, refByMessage.get(ref.message))) { current = false; break; }
                last = position;
            }
            if (!current) continue;
            const coverage = memory.level > 0 && memory.dependencies.length ? [] : review.coverage!;
            const start = positions.get(coverage[0]?.message) ?? -1;
            if (coverage.length && (start < 0 || coverage.some((ref, i) =>
                !sourceRefMatches(view.branch, ref, view.refs[start + i])))) continue;
            compatible.set(memory.id, review);
        }
        const byId = new Map(selectedById);
        const dependencies = (memory: MemoryRevision) => memory.level === 0 ? [] :
            (compatible.get(memory.id)?.dependencies ?? memory.dependencies).filter(id => {
                const child = revisions.get(id);
                return !child || child.level < memory.level;
            });
        const deps = new Set(view.memories.flatMap(dependencies));
        for (const id of deps) {
            if (byId.has(id)) continue;
            const selected = resolveSelected(id);
            if (selected) byId.set(id, selected);
        }
        const result = new Map<string, MemoryStatus>(),
            active = new Set<string>();
        const evaluate = (memory: MemoryRevision): MemoryStatus => {
            if (result.has(memory.id)) return result.get(memory.id)!;
            check(!active.has(memory.id), '摘要依赖循环');
            active.add(memory.id);
            let status: MemoryStatus = 'valid';
            if (memory.story !== view.branch.story || memory.branch !== view.branch.id) status = 'out_of_scope';
            else if (!memory.recall || memory.visibility !== 'public') status = 'excluded';
            else if (memory.anchor && !positions.has(memory.anchor)) status = 'out_of_scope';
            else if (memory.sourceRecovery) status = 'needs_review';
            else {
                const basis = bases.get(memory.basis)!;
                const requiredLength = requiredLengths.get(memory.id) ?? 0;
                const sources = localSources.get(memory.id);
                if (
                    !compatible.has(memory.id) &&
                    (sources
                        ? (localSummaryFallback(memory) && !sources.length || sources.some((r) => !sourceRefMatches(view.branch, r, refByMessage.get(r.message))))
                        : !dependencyOnly(memory) && basis.prefix < requiredLength)
                )
                    status = 'needs_review';
                if (memory.level === 0 && localSummaryFallback(memory) && sources?.length === 2 && !compatible.has(memory.id) &&
                    positions.get(sources[1].message) !== (positions.get(sources[0].message) ?? -2) + 1) status = 'needs_review';
                if (!(memory.level > 0 && memory.dependencies.length) && memory.coverage.length && !compatible.has(memory.id)) {
                    const first = positions.get(memory.coverage[0].message) ?? -1;
                    if (first < 0 || !sourceRefsMatch(view.branch, memory.coverage, view.refs.slice(first, first + memory.coverage.length)))
                        status = 'needs_review';
                }
                for (const dependency of dependencies(memory)) {
                    const child = byId.get(dependency);
                    if (!child) {
                        status = 'needs_rebuild';
                        break;
                    }
                    const childStatus = evaluate(child);
                    if (childStatus !== 'valid')
                        status = childStatus === 'needs_review' ? 'needs_review' : 'needs_rebuild';
                }
            }
            active.delete(memory.id);
            result.set(memory.id, status);
            return status;
        };
        for (const memory of view.memories) evaluate(memory);
        return result;
}

export async function keepSummary(lib: Library, view: CapturedView, memoryId: string, guard: () => boolean = () => true) {
    return keepSummaries(lib, view, [memoryId], guard);
}
/** A new human applicability decision for current L0 summaries; original evidence stays immutable. */
export async function confirmRecoveredSummaries(lib: Library, view: CapturedView, memoryIds: string[], guard: () => boolean = () => true, retainEventProse = false) {
    check(view.snapshot.id === view.branch.head && view.cutoff === view.snapshot.length, '只能确认当前完整档案');
    const requested = new Set(memoryIds), byId = new Map(view.memories.map(m => [m.id, m]));
    const positions = new Map(view.refs.map((r, i) => [r.message, i]));
    check(requested.size && requested.size === memoryIds.length, '请选择不重复的摘要');
    const memories = memoryIds.map(id => byId.get(id));
    check(memories.every((m): m is MemoryRevision => !!m && m.level === 0 &&
        m.recall && m.visibility === 'public' && !!m.content.trim() &&
        !!m.anchor && positions.has(m.anchor) &&
        view.sources.get(view.refs[positions.get(m.anchor)!].revision)?.role === 'assistant'),
    '只能人工确认当前已映射、可用的 L0 摘要；其他摘要需分别处理');
    check(new Set(memories.map(m => m.owner)).size === memories.length &&
        new Set(memories.map(m => m.anchor)).size === memories.length, '摘要映射重复，请先核对');
    return lib.transaction(STORES, 'readwrite', async tx => {
        const branch = await tx.get<Branch>('branches', view.branch.id);
        check(guard() && branch && branch.epoch === view.branch.epoch && branch.head === view.snapshot.id &&
            branch.view === view.selection.id, '视图已改变，请刷新后重新确认');
        const [snapshot, selection, stored] = await Promise.all([
            tx.get<Snapshot>('history_snapshots', branch.head),
            tx.get<MemoryView>('memory_views', branch.view),
            Promise.all(memories.map(m => tx.get<MemoryRevision>('memory_revisions', m.id))),
        ]);
        check(snapshot && selection && equal(await snapshotRefs(tx, snapshot), view.refs) &&
            stored.every((m, i) => equal(m, memories[i]) && selection.selections[memories[i].owner] === m!.id),
        '摘要或正文已改变，请刷新后重新确认');
        const revisions = memories.map(memory => {
            const { sourceRecovery, ...original } = memory;
            return { ...original, ...row('mr'), basis: snapshot.id,
                // The shared fixed snapshot plus this anchor is the exact manual applicability
                // prefix. Human confirmation uses current bodies independently of the old
                // generated summary dependencies, which remain intact on the old revision.
                inputRefs: [], coverage: [], dependencies: [],
                declaration: sourceRecovery
                    ? `人工核对恢复摘要：仅以当前楼层及此前正文为人工确认依据；旧生成来源仍缺失，原摘要、摘要依赖与来源声明保留（${memory.id}）。`
                    : `人工核对现有摘要：仅以当前楼层及此前正文为人工确认依据；原摘要、生成基线与来源声明保留，旧摘要依赖保留（${memory.id}）。`,
            } satisfies MemoryRevision;
        });
        // Retain the unchanged host fingerprint. A subsequent host observation must prefer this
        // selected manual revision, without rewriting the host text, sidecar or original evidence.
        const next: MemoryView = { ...row('mv'), branch: branch.id, selections: { ...selection.selections } };
        for (const revision of revisions) next.selections[revision.owner] = revision.id;
        await Promise.all(revisions.map(revision => tx.add('memory_revisions', revision)));
        if (retainEventProse) await rebindEditedEventSources(tx, branch, new Map(memories.map((m, i) => [m.id, revisions[i].id])));
        await publishMemoryView(tx, next, selection);
        branch.view = next.id;
        branch.epoch++;
        await tx.put('branches', branch);
        // One final live-host check for the whole batch, still inside the abortable transaction.
        check(guard(), '视图已改变，未保存本次确认；请刷新后重新确认');
        return revisions;
    });
}
/** Recover just the named live host leaf. The old generation need not exist.
 * The checked snapshot plus the anchor expresses human applicability without copying its prefix. */
export async function confirmUnselectedLeaf(lib: Library, view: CapturedView, binding: Binding,
    host: HostMemory, floor: number, guard: () => boolean): Promise<CapturedView> {
    const ref = view.refs[floor], source = ref && view.sources.get(ref.revision);
    check(view.cutoff === view.snapshot.length && view.branch.head === view.snapshot.id &&
        source?.role === 'assistant' && source.provenance.hostKey === host.anchorKey &&
        host.level === 0 && !host.seed && host.enabled && !host.private && host.content.trim() &&
        !view.memories.some(m => m.hostId === host.hostId || m.anchor === ref.message), '本楼摘要身份已改变，请重新核对');
    const [hash, generation] = await Promise.all([fingerprint(host), fingerprint([host.content, host.generationKey ?? null])]);
    return lib.transaction(['host_bindings', 'branches', 'memories', 'memory_revisions', 'memory_views'], 'readwrite', async tx => {
        const branch = await tx.get<Branch>('branches', view.branch.id);
        const live = await tx.get<Binding>('host_bindings', binding.id);
        check(guard() && branch && branch.epoch === view.branch.epoch && branch.head === view.snapshot.id &&
            branch.view === view.selection.id && live && !live.detached && live.branch === branch.id &&
            live.story === branch.story && equal(live, binding), '当前档案已改变，请重新核对');
        const families = (await tx.all<Memory>('memories', 'owner', binding.id)).filter(m => m.hostId === host.hostId);
        check(families.length === 1 && families[0].story === branch.story && !view.selection.selections[families[0].id],
            '摘要身份缺失或不唯一，请在本楼核对并手动修订摘要');
        const { retiredFingerprint, retiredGenerationFingerprint, ...family } = families[0];
        const memory: MemoryRevision = { ...row('mr'), owner: family.id, story: branch.story, branch: branch.id,
            hostId: host.hostId, content: host.content, storyTime: host.storyTime, level: 0, seed: false,
            recall: true, visibility: 'public', basis: branch.head, anchor: ref.message, fingerprint: hash,
            declaration: '人工核对摘要：确认适用于当前楼层及此前正文。', inputRefs: [], coverage: [], dependencies: [],
            ...(host.tags ? { tags: host.tags } : {}) };
        if (retiredFingerprint === hash || retiredGenerationFingerprint === generation) await tx.put('memories', family);
        await tx.add('memory_revisions', memory);
        const selection: MemoryView = { ...row('mv'), branch: branch.id, selections: { ...view.selection.selections, [family.id]: memory.id } };
        await publishMemoryView(tx, selection, view.selection);
        branch.view = selection.id; branch.epoch++;
        await tx.put('branches', branch);
        check(guard(), '聊天或摘要已改变，本次确认已取消');
        return { ...view, branch, selection, memories: [...view.memories, memory] };
    });
}
/** Explicit approval; immutable generation provenance is never rewritten. */
export async function keepSummaries(lib: Library, view: CapturedView, memoryIds: string[], guard: () => boolean = () => true,
    checkedStates?: ReadonlyMap<string, MemoryStatus>, retired?: { scope: string; hosts: HostMemory[] }, sequential = false) {
    check(view.snapshot.id === view.branch.head && view.cutoff === view.snapshot.length, '只能审核当前完整档案');
    const requested = new Set(memoryIds), states = checkedStates ?? await statuses(lib, view);
    const byId = new Map(view.memories.map(m => [m.id, m]));
    const targets = retired?.hosts.length ? await retiredHigherHashes(retired.hosts) : [];
    check((requested.size || targets.length) && requested.size === memoryIds.length, '请选择不重复的摘要');
    check([...requested].every(id => {
        const memory = byId.get(id);
        return memory?.recall && memory.visibility === 'public' && memory.branch === view.branch.id && memory.story === view.branch.story;
    }), '摘要不在当前有效范围');
    await lib.transaction(STORES, 'readwrite', async tx => {
        const branch = await tx.get<Branch>('branches', view.branch.id);
        check(guard() && branch && branch.epoch === view.branch.epoch && branch.head === view.snapshot.id && branch.view === view.selection.id, '视图已改变，请刷新');
        const positions = new Map(view.refs.map((r,i) => [r.message,i]));
        const currentByOwner = new Map(view.memories.map(m => [m.owner,m]));
        const restored = targets.length ? await restoreRetiredHigher(tx, view, retired!.scope, targets) : [];
        for (const memory of restored) currentByOwner.set(memory.owner, memory);
        if (sequential) {
            // Every step is a distinct applicability decision. Replacing the selected
            // revision keeps its ancestors pending even when this step preserves text.
            const known = new Map<string, MemoryRevision | undefined>(byId);
            const replacements = new Map<string, string>(), revisions = [...restored];
            const planned = new Set<string>();
            for (const memory of restored) {
                check(memory.dependencies.every(id => states.get(id) === 'valid' || planned.has(id)),
                    '请先审核或修复下级摘要；不存在的来源不能直接保留');
                planned.add(memory.id);
            }
            const basisRefs = new Map<string, SourceRef[]>([[view.snapshot.id, view.refs]]);
            for (const memory of memoryIds.map(id => byId.get(id)!).sort((a, b) => a.level - b.level)) {
                check(!memory.sourceRecovery, '旧核心包缺少这条摘要的生成来源；请核对当前正文后手动确认或重新生成，不可直接保留');
                let original: readonly SourceRef[] = [];
                if (localSummaryFallback(memory) || !memory.inputRefs.length && !memory.dependencies.length) {
                    let refs = basisRefs.get(memory.basis);
                    if (!refs) {
                        const basis = await tx.get<Snapshot>('history_snapshots', memory.basis);
                        check(basis, '摘要基线缺失');
                        refs = await snapshotRefs(tx, basis); basisRefs.set(memory.basis, refs);
                    }
                    const index = memory.anchor ? refs.findIndex(ref => ref.message === memory.anchor) : -1;
                    const previous = index > 0 ? refs[index - 1] : undefined;
                    const role = previous && (view.sources.get(previous.revision) ?? await tx.get<Revision>('source_revisions', previous.revision))?.role;
                    original = ownSummarySources(memory, refs, role === 'user' ? previous!.message : undefined);
                } else original = ownSummarySources(memory, []);
                let last = -1;
                const inputRefs = original.map(ref => {
                    const index = positions.get(ref.message) ?? -1;
                    check(index > last, '来源已删除或重排，不能直接保留；请手改或重新生成摘要');
                    last = index; return view.refs[index];
                });
                check(!memory.anchor || positions.has(memory.anchor) && inputRefs.some(ref => ref.message === memory.anchor), '摘要来源楼层已删除或缺少自身来源');
                const coverage = memory.level > 0 ? [] : memory.coverage.map(ref => view.refs[positions.get(ref.message) ?? -1]);
                check(coverage.every(Boolean) && (!coverage.length || equal(coverage, view.refs.slice(positions.get(coverage[0].message)!, positions.get(coverage[0].message)! + coverage.length))), '摘要覆盖范围已改变');
                const dependencies: string[] = [];
                for (const id of summaryDependencies(memory)) {
                    if (!known.has(id)) known.set(id, await tx.get<MemoryRevision>('memory_revisions', id));
                    const prior = known.get(id);
                    if (prior && prior.level >= memory.level) continue;
                    const selected = prior && currentByOwner.get(prior.owner);
                    check(selected && selected.level < memory.level && selected.branch === branch.id && selected.story === branch.story &&
                        (states.get(selected.id) === 'valid' || planned.has(selected.id)),
                    '请先审核或修复下级摘要；不存在的来源不能直接保留');
                    dependencies.push(selected.id);
                }
                const revision: MemoryRevision = { ...memory, ...row('mr'), basis: view.snapshot.id,
                    inputRefs, coverage, dependencies,
                    declaration: `人工逐项确认：内容适用于当前${memory.level > 0 ? '下级摘要' : '本轮正文'}；原确认版本保留（${memory.id}）。` };
                revisions.push(revision); replacements.set(memory.id, revision.id);
                planned.add(revision.id);
                currentByOwner.set(revision.owner, revision);
                await tx.add('memory_revisions', revision);
            }
            const next: MemoryView = { ...row('mv'), branch: branch.id, selections: { ...view.selection.selections } };
            for (const revision of revisions) next.selections[revision.owner] = revision.id;
            await rebindEditedEventSources(tx, branch, replacements);
            await publishMemoryView(tx, next, view.selection);
            branch.view = next.id; branch.epoch++;
            await tx.put('branches', branch);
            check(guard(), '视图已改变，未保存本次确认；请刷新后重新确认');
            return;
        }
        const plans = new Map<string, Review>();
        const prefixes = new Map<string, { length: number; matched: number }>();
        const dependenciesById = new Map(byId);
        for (const id of requested) {
            const memory = byId.get(id)!;
            check(!memory.sourceRecovery, '旧核心包缺少这条摘要的生成来源；请核对当前正文后手动确认或重新生成，不可直接保留');
            let sourceRefs: SourceRef[];
            if (!memory.inputRefs.length && !dependencyOnly(memory)) {
                let prefix = prefixes.get(memory.basis);
                if (!prefix) {
                    const basis = await tx.get<Snapshot>('history_snapshots', memory.basis);
                    check(basis, '摘要基线缺失');
                    const entries = await snapshotRefs(tx, basis);
                    let matched = 0;
                    while (matched < entries.length && entries[matched].message === view.refs[matched]?.message) matched++;
                    prefix = { length: entries.length, matched }; prefixes.set(memory.basis, prefix);
                }
                const count = memory.anchor ? (positions.get(memory.anchor) ?? -1) + 1 : prefix.length;
                check(count <= prefix.matched, '来源前缀身份已改变或重排，请手改或重新生成摘要');
                sourceRefs = view.refs.slice(0, count);
            } else {
                let last = -1;
                sourceRefs = memory.inputRefs.map(ref => {
                    const pos = positions.get(ref.message) ?? -1;
                    check(pos > last, '来源已删除或重排，不能直接保留；请手改或重新生成摘要');
                    last = pos; return view.refs[pos];
                });
            }
            check(!memory.anchor || positions.has(memory.anchor), '摘要来源楼层已删除');
            const coverage = memory.coverage.map(r => view.refs[positions.get(r.message) ?? -1]);
            check(coverage.every(Boolean) && (!coverage.length || equal(coverage, view.refs.slice(positions.get(coverage[0].message)!, positions.get(coverage[0].message)! + coverage.length))), '摘要覆盖范围已改变');
            // Retain old L0 context IDs as historical receipt data, without
            // resolving them or requiring their current summaries to be valid.
            const dependencies: string[] = memory.level === 0 ? [...memory.dependencies] : [];
            for (const oldId of summaryDependencies(memory)) {
                const prior = dependenciesById.get(oldId) ?? await tx.get<MemoryRevision>('memory_revisions', oldId);
                if (prior) dependenciesById.set(oldId, prior);
                if (prior && prior.level >= memory.level) { dependencies.push(oldId); continue; }
                const selected = prior && currentByOwner.get(prior.owner);
                check(selected && selected.id !== memory.id, '依赖摘要已删除或无法匹配，请手改或重新生成摘要');
                dependencies.push(selected.id);
            }
            plans.set(id, { ...row('review'), story: branch.story, branch: branch.id, owner: id,
                snapshot: view.snapshot.id, decision: 'compatible', origin: 'manual', created: Date.now(),
                reviewSchema: 2, sourceRefs, coverage, dependencies });
        }
        // Check every dependency against this same batch or the captured valid selection.
        // Queue structural edges once; generation context is not a live dependency.
        const inputs = new Map([...plans.values()].map(r => [r.owner, byId.get(r.owner)!.level > 0
            ? r.dependencies!.filter(id => (dependenciesById.get(id)?.level ?? -1) < byId.get(r.owner)!.level) : []]));
        for (const m of restored) inputs.set(m.id, m.dependencies);
        const remaining = new Map<string, number>(), parents = new Map<string, string[]>(), ready: string[] = [];
        for (const [id, children] of inputs) {
            let count = 0;
            for (const child of children) {
                if (!inputs.has(child)) {
                    check(states.get(child) === 'valid', '请先审核或修复依赖摘要；不存在的来源不能直接保留');
                    continue;
                }
                const group = parents.get(child);
                if (group) group.push(id); else parents.set(child, [id]);
                count++;
            }
            remaining.set(id, count);
            if (!count) ready.push(id);
        }
        for (let i = 0; i < ready.length; i++) for (const parent of parents.get(ready[i]) ?? []) {
            const count = remaining.get(parent)! - 1;
            remaining.set(parent, count);
            if (!count) ready.push(parent);
        }
        check(ready.length === inputs.size, '请先审核或修复依赖摘要；摘要依赖存在循环');
        await Promise.all([...plans.values()].map(review => tx.add('reviews', review)));
        if (restored.length) {
            const next = { ...row('mv'), branch: branch.id, selections: { ...view.selection.selections } };
            for (const memory of restored) next.selections[memory.owner] = memory.id;
            await publishMemoryView(tx, next, view.selection);
            branch.view = next.id;
        }
        check(guard(), '视图已改变，请刷新');
        branch.epoch++;
        await tx.put('branches', branch);
    });
}
/** Explicit fixed-parent fork; bindings are never inferred from matching content. */
export async function forkBranch(lib: Library, parent: CapturedView, scope: string, guard: () => boolean = () => true): Promise<Branch> {
    const events = await eventView(lib, parent, true);
    return lib.transaction(STORES, 'readwrite', async (tx) => {
        const liveParent = await tx.get<Branch>('branches', parent.branch.id);
        check(equal(liveParent, parent.branch), '父分支已改变，请重新选择分支');
        const [sources, chains] = await Promise.all([
            Promise.all(parent.refs.map(async ref => !!await readSource(tx, ref.revision))),
            Promise.all(events.cards.map(card => tx.get('event_chains', card.chain.id))),
        ]);
        check(sources.every(Boolean), '分叉来源正文已不再保留，请重新选择当前分支');
        check(chains.every((chain, index) => equal(chain, events.cards[index].chain)), '父事件已改变，请重新选择分支');
        check(guard(), '聊天已改变，请重新选择分支');
        check(!(await tx.all<Binding>('host_bindings')).some((b) => !b.detached && b.scope === scope), '目标聊天已绑定');
        const branch: Branch = {
            ...row('br'),
            story: parent.branch.story,
            head: '',
            view: '',
            // Inherited event history retains its ordering; later child edits follow it.
            epoch: parent.branch.epoch + 1,
            fork: {
                branch: parent.branch.id,
                snapshot: parent.snapshot.id,
                length: parent.cutoff,
                anchor: parent.refs.at(-1) ?? null,
            },
        };
        branch.head = (await publishSnapshot(tx, branch, parent.refs, parent.snapshot.variants?.slice(0, parent.cutoff))).id;
        const selection: MemoryView = { ...row('mv'), branch: branch.id, selections: {} };

        branch.view = selection.id;
        const binding: Binding = {
            ...row('hb'),
            story: branch.story,
            branch: branch.id,
            scope,
            generation: 1,
            intent: 'fork',
        };
        await tx.add('host_bindings', binding);
        const parentBindings = await tx.all<Binding>('host_bindings', 'branch', parent.branch.id);
        const parentMessages = new Set(parent.refs.map(ref => ref.message));
        for (const sourceBinding of parentBindings) {
            for (const mapping of await tx.all<Mapping>('message_mappings', 'owner', sourceBinding.id)) {
                if (parentMessages.has(mapping.message))
                    await tx.add('message_mappings', {
                        ...mapping,
                        ...row('map'),
                        owner: binding.id,
                    });
            }
        }
        const mapMemory = await inheritForkMemory(tx, parent, branch, binding, selection, events);
        await inheritTableHistory(tx, liveParent!, branch, parent.refs, parent.snapshot.variants?.slice(0, parent.cutoff), mapMemory);
        await publishMemoryView(tx, selection);
        await tx.add('branches', branch);
        check(guard(), '聊天已改变，本次分叉已撤销');
        return branch;
    });
}
