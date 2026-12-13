import 'fake-indexeddb/auto';
import { beforeEach, afterEach, test, expect, vi } from 'vitest';
import { fixture } from './fixtures';
import * as bridge from './bridge';
import * as db from './db';
import * as settings from '@/api/settings';
import * as context from '@/st/context';
import * as engine from '@/memory/engine';
import * as indexing from '@/memory/vector/index';
import * as scope from '@/memory/vector/scope';
import * as vector from '@/memory/vector/store';
import * as embed from '@/memory/vector/embed';
import * as rewrite from '@/memory/vector/rewrite';
import * as lexical from '@/memory/vector/bm25';
import * as knowledge from '@/memory/vector/knowledge';
import { clearRecallInjection, runVectorRecall } from '@/memory/vector/recall';
import { recallDebug } from '@/memory/vector/debug';
import { capture } from './canonical';
import { editEvent } from './events';
let lib: db.Library, view: Awaited<ReturnType<typeof fixture>>['view'], leaves: bridge.CanonicalLeaf[], inject: ReturnType<typeof vi.fn>, host = 'stable';
const original = JSON.parse(JSON.stringify(settings.apiSettings.vector));
beforeEach(async () => {
    const f = await fixture(4);
    lib = f.lib;
    view = f.view;
    host = 'stable';
    inject = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { } });
    Object.assign(settings.apiSettings.vector, { enabled: true, knowledge: { enabled: false, count: 1, threshold: .8, maxChars: 2000 } });
    Object.assign(settings.apiSettings.vector.recall, { minAiFloors: 0, rerankCandidates: 10, bm25Candidates: 10, fusionCandidates: 10, bm25Count: 1, rrfCount: 1, fullTextCount: 1, finalRecallCount: 3, embeddingThreshold: .8, rerankThreshold: .9 });
    vi.spyOn(settings, 'engineActiveHere').mockReturnValue(true);
    vi.spyOn(db, 'activeLibrary').mockResolvedValue(lib);
    vi.spyOn(bridge, 'dailyInstalled').mockReturnValue(true);
    vi.spyOn(bridge, 'syncDaily').mockImplementation(async () => view);
    vi.spyOn(bridge, 'recallHostVersion').mockImplementation(() => host);
    leaves = view.memories.map((m, i) => ({ leafId: m.id, hostId: m.hostId, docHash: m.fingerprint, payloadHash: m.fingerprint, document: m.content, mesFull: f.input.messages[i * 2 + 1].content, storyTime: '', msgIndex: i * 2 + 1 }));
    vi.spyOn(bridge, 'canonicalLeaves').mockImplementation(() => leaves);
    vi.spyOn(context, 'getContext').mockReturnValue({ chat: [...f.input.messages.map(m => ({
      is_user: m.role === 'user', is_system: true, mes: m.content,
    })), { is_user: true, mes: '玉佩' }], setExtensionPrompt: inject } as any);
    vi.spyOn(scope, 'currentVectorDb').mockReturnValue('synthetic-db');
    vi.spyOn(scope, 'currentChatId').mockReturnValue('synthetic');
    vi.spyOn(scope, 'currentChatScope').mockReturnValue('chat:synthetic');
    vi.spyOn(scope, 'recallScopes').mockReturnValue(['chat:synthetic', 'bundle:foreign']);
    vi.spyOn(scope, 'currentBundleHashes').mockReturnValue([]);
    vi.spyOn(engine, 'resolveKeepStart').mockReturnValue(1);
    vi.spyOn(indexing, 'ensureRecallIndex').mockResolvedValue(undefined);
    vi.spyOn(indexing, 'collectLeaves').mockImplementation(() => leaves);
    vi.spyOn(embed, 'embedTexts').mockResolvedValue([new Float32Array([1, 0])]);
    vi.spyOn(rewrite, 'rewriteQuery').mockResolvedValue({ intent: '合成召回', queries: ['玉佩'] });
    vi.spyOn(vector, 'vecSearch').mockImplementation(async () => ({ results: leaves.map(l => ({ ...l, scope: 'chat:synthetic', similarity: .85, queryIndex: 0 })) }));
    vi.spyOn(lexical, 'searchBm25').mockImplementation(async () => ({ hits: leaves.map((l, i) => ({ id: l.leafId, score: 10 - i })), persistent: false }) as any);
    vi.spyOn(embed, 'rerankDocuments').mockResolvedValue([{ index: 0, score: .99 }]);
    clearRecallInjection();
    inject.mockClear();
});
afterEach(() => { lib.close(); Object.assign(settings.apiSettings.vector, original); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const text = () => String(inject.mock.calls.at(-1)?.[1] ?? '');
test('adapter keeps native ranking and quotas but upgrades full text from canonical payload', async () => {
    vi.mocked(vector.vecSearch).mockResolvedValue({ results: leaves.map(l => ({ ...l, mesFull: 'STALE_BACKEND_BODY', document: 'STALE_BACKEND_SUMMARY', scope: 'chat:synthetic', similarity: .85, queryIndex: 0 })) });
    await runVectorRecall();
    expect(text()).toContain(leaves[0].mesFull);
    expect(text()).toContain(leaves[1].document);
    expect(text()).toContain(leaves[2].document);
    expect(text()).not.toContain('STALE_BACKEND');
    expect(inject.mock.calls.at(-1)?.[0]).toBe('mnemosyne_vector_recall');
});
test('foreign scopes and unknown revisions are removed before rerank, preserving valid candidates', async () => {
    vi.mocked(vector.vecSearch).mockResolvedValue({ results: [{ ...leaves[0], leafId: 'foreign', mesFull: 'FOREIGN_BODY', scope: 'bundle:foreign', similarity: 1, queryIndex:0 },
            { ...leaves[0], mesFull: 'WRONG_SCOPE', scope: 'chat:other', similarity: 1, queryIndex:0 }, { ...leaves[0], scope: 'chat:synthetic', similarity: .85, queryIndex:0 }] });
    await runVectorRecall();
    const docs = vi.mocked(embed.rerankDocuments).mock.calls[0][1];
    expect(docs.join()).not.toContain('FOREIGN');
    expect(docs.join()).not.toContain('WRONG_SCOPE');
    expect(text()).toContain(leaves[0].mesFull);
});
test('late rerank result after host edit is never injected', async () => {
    vi.mocked(embed.rerankDocuments).mockImplementation(async () => { host = 'changed'; return [{ index: 0, score: .99 }]; });
    await runVectorRecall();
    expect(text()).toBe('');
    expect(recallDebug.status).toContain('召回失败');
});
test('an event edit during rerank advances DB epoch and blocks obsolete recall publication', async () => {
    vi.mocked(embed.rerankDocuments).mockImplementation(async () => { await editEvent(lib, view, null, { title: '人工变化', status: 'open', keywords: [] }, { memory: view.memories[0].id, active: true, kind: 'progress' }); return [{ index: 0, score: .99 }]; });
    await runVectorRecall();
    expect(text()).toBe('');
    expect(recallDebug.status).toContain('召回失败');
});

test('同步档案还未结束时取消也释放召回，迟到的档案不启动旧请求', async () => {
    let release!: (value: typeof view) => void;
    vi.mocked(bridge.syncDaily).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const first = runVectorRecall();
    await vi.waitFor(() => expect(bridge.syncDaily).toHaveBeenCalledTimes(1));
    clearRecallInjection();
    await first;
    await runVectorRecall();
    expect(recallDebug.status).toBe('召回完成');
    const completed = JSON.stringify(recallDebug);
    release(view);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(rewrite.rewriteQuery).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(recallDebug)).toBe(completed);
});
test('canonical unavailable still permits independently budgeted knowledge recall', async () => {
    vi.mocked(bridge.syncDaily).mockRejectedValue(new Error('canonical blocked'));
    leaves = [];
    settings.apiSettings.vector.knowledge.enabled = true;
    vi.spyOn(knowledge, 'listKnowledgeMetadata').mockResolvedValue([{ id: 'knowledge', database: 'synthetic-db', name: '合成知识', delimiter: '---', chunkCount: 1, enabled: true, embedding: knowledge.embeddingIdentity(), revision: '1' }]);
    vi.spyOn(knowledge, 'searchKnowledge').mockResolvedValue({ text: '独立知识，额度未受摘要阻塞影响', status: '已命中', hits: [] });
    await runVectorRecall();
    expect(text()).toContain('独立知识');
    expect(recallDebug.summaryStatus).toBe('归档失败');
    expect(recallDebug.knowledgeStatus).toBe('已注入');
    expect(recallDebug.status).toBe('降级召回');
    expect(vector.vecSearch).not.toHaveBeenCalled();
    expect(indexing.ensureRecallIndex).not.toHaveBeenCalled();
});
test('rerank fallback uses cosine for legacy tier behavior while reporting no fabricated rerank score', async () => {
    settings.apiSettings.vector.recall.rerankThreshold = .8;
    vi.mocked(embed.rerankDocuments).mockRejectedValue(new Error('unavailable'));
    await runVectorRecall();
    expect(text()).toContain(leaves[0].mesFull);
    expect(recallDebug.rerank.every((h: any) => h.rerankScore === null)).toBe(true);
});


test('摘要事件校验失效只丢弃摘要，知识库仍完成注入', async () => {
    settings.apiSettings.vector.knowledge.enabled = true;
    vi.spyOn(knowledge, 'listKnowledgeMetadata').mockResolvedValue([{ id: 'knowledge', database: 'synthetic-db', name: '合成知识', delimiter: '---', chunkCount: 1, enabled: true, embedding: knowledge.embeddingIdentity(), revision: '1' }]);
    vi.spyOn(knowledge, 'searchKnowledge').mockResolvedValue({ text: '独立知识', status: '已命中', hits: [] });
    vi.mocked(embed.rerankDocuments).mockImplementation(async () => {
        await editEvent(lib, view, null, { title: '变化', status: 'open', keywords: [] }, { memory: view.memories[0].id, active: true, kind: 'progress' });
        return [{ index: 0, score: .99 }];
    });
    await runVectorRecall();
    expect(text()).toBe('独立知识');
    expect(recallDebug.summaryStatus).toBe('处理失败');
    expect(recallDebug.knowledgeStatus).toBe('已注入');
    expect(recallDebug.status).toBe('降级召回');
});

test.each(['active', 'missing', 'omit', 'repeated user', 'stale swipe', 'unmarked'])('focus neighbors use current eligible adjacent replies (%s)', async mode => {
    settings.apiSettings.vector.recall.bm25Candidates = 0;
    const [before, anchor, answer, after] = leaves;
    const focus = mode === 'unmarked' ? undefined : 1;
    vi.mocked(rewrite.rewriteQuery).mockResolvedValue({ intent: '现在的场景', queries: ['背景', '当时的回答'], focusQueryIndex: focus });
    vi.mocked(embed.embedTexts).mockResolvedValue([new Float32Array([1, 0]), new Float32Array([0, 1])]);
    const chat = context.getContext()!.chat;
    if (mode === 'missing') leaves = leaves.filter(l => l !== answer);
    if (mode === 'omit') chat[answer.msgIndex].extra = { bbs_omit: true };
    if (mode === 'repeated user') chat[answer.msgIndex].is_user = true;
    vi.mocked(vector.vecSearch).mockImplementation(async (_db, _scopes, _vecs, opts) => ({
        results: [{ ...before, scope: 'chat:synthetic', similarity: .9, queryIndex: 0 }],
        focusLeafIds: opts?.focus ? [mode === 'stale swipe' ? 'old-revision' : anchor.leafId, before.leafId] : undefined,
    }));
    vi.mocked(embed.rerankDocuments).mockImplementation(async (_query, docs) => {
        return docs.map((doc, index) => ({ index, score: doc.includes(answer.mesFull) ? 1 : .5 })).sort((a,b) => b.score-a.score);
    });
    await runVectorRecall();
    expect(recallDebug.focusQueryIndex).toBe(focus);
    expect(vi.mocked(embed.rerankDocuments).mock.calls[0][0]).toBe(focus === undefined
        ? '现在的场景' : '重点问题：当时的回答\n当前场景：现在的场景');
    const docs = vi.mocked(embed.rerankDocuments).mock.calls[0][1];
    expect(docs.filter(doc => doc.includes(before.mesFull))).toHaveLength(1);
    expect(docs).not.toContain(after.mesFull);
    if (mode === 'active') {
        expect(text()).toContain(answer.mesFull);
        expect(recallDebug.fusion.find(h => h.leafId === answer.leafId)).toMatchObject({
            source: `#${answer.msgIndex}`, neighborOfFloor: anchor.msgIndex, score: null,
        });
    } else expect(docs).not.toContain(answer.mesFull);
    if (mode === 'unmarked') expect(docs).toHaveLength(1);
});

test.each(['shared', 'both sides', 'two anchors', 'already selected', 'only brief', 'empty body', 'ineligible', 'partial rerank', 'changed'])(
    'attaches at most one focus anchor’s eligible summaries after allocating normal slots (%s)', async mode => {
        const [a, b, c, d] = leaves;
        const cfg = settings.apiSettings.vector.recall;
        Object.assign(cfg, { fullTextCount: 2, finalRecallCount: 2, bm25Count: 0, rrfCount: 0 });
        vi.mocked(rewrite.rewriteQuery).mockResolvedValue({ queries: ['背景', '当时的回答'], focusQueryIndex: 1, intent: '合成场景' });
        vi.mocked(embed.embedTexts).mockResolvedValue([new Float32Array([1, 0]), new Float32Array([0, 1])]);
        const anchors = mode === 'two anchors' ? [a.leafId, d.leafId] : [d.leafId, b.leafId];
        if (mode === 'only brief' || mode === 'already selected') cfg.bm25Count = 1;
        if (mode === 'empty body') b.mesFull = '';
        if (mode === 'ineligible') context.getContext()!.chat[c.msgIndex].extra = { bbs_omit: true };
        vi.mocked(vector.vecSearch).mockResolvedValue({ results: [a, b, d].map(leaf => ({
            ...leaf, scope: 'chat:synthetic', similarity: .72, queryIndex: 0,
        })), focusLeafIds: anchors });
        // Include c independently in the ordinary candidate pool too, unless its floor is excluded.
        vi.mocked(lexical.searchBm25).mockResolvedValue({ hits: mode === 'ineligible' ? [] :
            [mode === 'only brief' ? b : c].map(leaf => ({ id: leaf.leafId, score: 8 })), persistent: true });
        const winners = mode === 'both sides' ? [b, d] : mode === 'two anchors' ? [d, a] : mode === 'only brief' ? [a] :
            mode === 'already selected' ? [b] : [b, a];
        vi.mocked(embed.rerankDocuments).mockImplementation(async (_query, docs) => {
            if (mode === 'changed') host = 'other swipe';
            return docs.flatMap((doc, index) => {
                if (mode === 'partial rerank' && doc === c.mesFull) return [];
                const rank = winners.findIndex(h => doc === (h.mesFull || h.document));
                return [{ index, score: rank < 0 ? .42 : .97 - rank * .01 }];
            }).sort((x, y) => y.score - x.score);
        });
        await runVectorRecall();
        expect(vi.mocked(embed.rerankDocuments).mock.calls[0][0]).toBe('重点问题：当时的回答\n当前场景：合成场景');
        if (mode === 'changed') { expect(text()).toBe(''); return; }
        const extras = recallDebug.rerank.filter(h => h.tier === 'neighbor');
        switch (mode) {
            case 'shared':
            case 'partial rerank':
                expect(extras.map(h => h.leafId)).toEqual([c.leafId]);
                expect(extras[0].rerankScore).toBe(mode === 'partial rerank' ? null : .42);
                expect(text()).toContain(a.mesFull);
                expect(text().indexOf(b.mesFull)).toBeLessThan(text().indexOf(c.document));
                expect(text()).not.toContain(c.mesFull);
                break;
            case 'both sides':
                expect(extras.map(h => h.leafId).sort()).toEqual([a.leafId, c.leafId].sort());
                expect(text().match(/\[#\d+\]/g)).toEqual(['[#3]', '[#7]', '[#1]', '[#5]']);
                expect(text()).toContain(`（#3 的相邻摘要）[#1] ${a.document}`);
                expect(text()).toContain(`（#3 的相邻摘要）[#5] ${c.document}`);
                expect(text().split(c.document)).toHaveLength(2);
                break;
            case 'two anchors':
                expect(extras.map(h => h.leafId)).toEqual([c.leafId]);
                expect(text().match(/\[#\d+\]/g)).toEqual(['[#1]', '[#7]', '[#5]']);
                expect(text()).toContain(`（#7 的相邻摘要）[#5] ${c.document}`);
                expect(text()).not.toContain(b.document);
                break;
            case 'already selected':
                expect(extras.map(h => h.leafId)).toEqual([a.leafId]);
                expect(text().split(c.document)).toHaveLength(2);
                expect(recallDebug.rerank.find(h => h.leafId === c.leafId)?.tier).toBe('brief');
                break;
            case 'empty body':
                expect(text()).toContain(b.document);
                expect(recallDebug.rerank.find(h => h.leafId === b.leafId)?.tier).toBe('brief');
                expect(text().indexOf(a.mesFull)).toBeLessThan(text().indexOf(b.document));
                expect(extras).toHaveLength(0);
                expect(text()).not.toContain(c.document);
                break;
            default:
                expect(extras).toHaveLength(0);
                expect(text()).not.toContain(c.document);
        }
        expect(embed.rerankDocuments).toHaveBeenCalledTimes(1);
        expect(vector.vecSearch).toHaveBeenCalledTimes(1);
    });

test('邻楼越过截断线进入重排时，仅展示一次并保留原融合名次、补位信息', async () => {
    settings.apiSettings.vector.recall.fusionCandidates = 1;
    vi.mocked(rewrite.rewriteQuery).mockResolvedValue({ queries: ['交接'], focusQueryIndex: 0, intent: '场景' });
    vi.mocked(vector.vecSearch).mockResolvedValue({ results: leaves.map(l => ({
        ...l, scope: 'chat:synthetic', similarity: .85, queryIndex: 0,
    })), focusLeafIds: [leaves[2].leafId] });
    await runVectorRecall();
    expect(recallDebug.rerankCount).toBe(3);
    expect(recallDebug.fusion.map(h => h.fusionRank)).toEqual([1, 2, 4, 3]);
    expect(recallDebug.fusion[2]).toMatchObject({ source: '#7', neighborOfFloor: 5, score: 2 / 64, summaryRank: 4 });
    expect(vi.mocked(embed.rerankDocuments).mock.calls[0][1]).toEqual([0, 1, 3].map(i => leaves[i].mesFull));
});
