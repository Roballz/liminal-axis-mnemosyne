import MiniSearch from 'minisearch';

import { pageRankBonuses } from './local-pagerank';
import { RecallTagIndex, type LocalFields, type LocalQuery } from './local-signals';

export interface LexicalDocument { id: string; text: string; tags?: LocalFields }
export interface LexicalRequest {
  local?: LocalQuery;
  database: string; scope: string; documents: LexicalDocument[]; queries: string[]; exclude: string[]; topK: number;
}
// A full request also validates a persisted index on cold start. A delta
// applies only to the successfully acknowledged state of this same worker.
export interface LexicalWorkerRequest extends LexicalRequest { removed?: string[] }
export interface LexicalResult { hits: { id: string; score: number; reasons?: string[] }[]; persistent: boolean }
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;
const VERSION = `minisearch-7.2-bm25plus-tags-v2-${segmenter ? 'segmenter' : 'bigram'}`;
const stop = new Set(['的', '了', '着', '吗', '呢', '啊', '是', '在', '和', '与', '及', '一个']);
/** Unicode 分词保留名称和数字；旧 WebView 无 Segmenter 时用汉字双字组回退。 */
export function tokenize(text: string): string[] {
  const normalized = text.normalize('NFKC').toLowerCase();
  const terms = segmenter
    ? [...segmenter.segment(normalized)].filter(p => p.isWordLike).map(p => p.segment)
    : normalized.match(/[\p{Script=Han}]+|[\p{L}\p{N}_]+/gu)?.flatMap(word =>
      /^[\p{Script=Han}]{2,}$/u.test(word) ? Array.from(word).slice(1).map((_, i) => word.slice(i, i + 2)) : [word]) || [];
  return terms.filter(t => !stop.has(t));
}
const options = { fields: ['text', 'concepts', 'hooks'],
  extractField: (doc: LexicalDocument, field: string) => field === 'concepts' || field === 'hooks'
    ? doc.tags?.[field]?.join(' ') : doc[field as 'id' | 'text'],
  tokenize, searchOptions: { prefix: false, fuzzy: false, combineWith: 'OR' as const } };
export type LexicalSnapshot = { key: string; version: string; documents: LexicalDocument[]; index: string; changes?: Change[] };
type Change = { id: string; doc?: LexicalDocument };
type StoredPatch = Change & { erase?: boolean };
export interface LexicalPersistence {
  load(key: string): Promise<LexicalSnapshot | undefined>;
  save(snapshot: LexicalSnapshot): Promise<unknown>;
  patch?(key: string, changes: StoredPatch[]): Promise<unknown>;
}
let dbPromise: Promise<IDBDatabase> | undefined;
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open('mnemosyne_bm25_local', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('indexes', { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { dbPromise = undefined; reject(request.error); };
  });
  return dbPromise;
}
// Store deltas beside the base snapshot using compound keys. One edited
// summary costs one small put, and repeated edits overwrite that same row.
async function persisted(key: string, snapshot?: LexicalSnapshot, patch?: StoredPatch[]): Promise<LexicalSnapshot | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('indexes', snapshot || patch ? 'readwrite' : 'readonly');
    const store = tx.objectStore('indexes');
    const range = IDBKeyRange.bound([key], [key, []]);
    if (patch) {
      for (const change of patch) {
        const rowKey = [key, change.id];
        if (change.erase) store.delete(rowKey);
        else store.put({ key: rowKey, ...change });
      }
      tx.oncomplete = () => resolve(undefined);
    } else if (snapshot) {
      store.delete(range); store.put(snapshot);
      tx.oncomplete = () => resolve(snapshot);
    } else {
      const base = store.get(key), changes = store.getAll(range);
      tx.oncomplete = () => resolve(base.result && { ...base.result, changes: changes.result });
    }
    tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
  });
}

/** Worker 内只保留当前 scope；IndexedDB 是可重建的派生缓存，不承担原文保管。 */
export class LexicalIndex {
  private key = '';
  private index = new MiniSearch<LexicalDocument>(options);
  private documents = new Map<string, LexicalDocument>();
  private signals = new RecallTagIndex();
  private dirty = new Map<string, Change>();
  private baseIds = new Set<string>();
  private patchedIds = new Set<string>();
  private generation = 0;
  private revision = 0;
  private persistedRevision = -1;
  private ready = false;
  private saveRequested = false;
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saving?: Promise<void>;
  constructor(private readonly storage: LexicalPersistence = {
    load: key => persisted(key), save: snapshot => persisted(snapshot.key, snapshot),
    patch: (key, changes) => persisted(key, undefined, changes),
  }) {}

  private scheduleSave(): void {
    if (!this.ready || this.revision === this.persistedRevision) return;
    this.saveRequested = true;
    if (this.saving || this.saveTimer !== undefined) return;
    // A later Worker task: returning hits/postMessage happens before serialization.
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.flushPending().catch(() => {}); // Dirty revision remains retryable.
    }, 0);
  }

  /** Drain the latest pending revision. Failed writes retain dirty state; a new
   * search retries them. One in-flight write never clears a newer generation. */
  flushPending(): Promise<void> {
    if (this.saveTimer !== undefined) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
    if (this.saving) return this.saving.then(() => this.flushPending());
    const task = Promise.resolve().then(async () => {
      if (!this.ready || this.revision === this.persistedRevision) return;
      const generation = this.generation, revision = this.revision;
      this.saveRequested = false;
      // No await between the two projections: both describe this exact revision.
      const changes = [...this.dirty.values()];
      const compact = this.patchedIds.size >= Math.max(256, this.documents.size / 2);
      if (this.storage.patch && this.persistedRevision >= 0 && !compact) {
        const patch = changes.map(c => !c.doc && !this.baseIds.has(c.id) ? { ...c, erase: true } : c);
        await this.storage.patch(this.key, patch);
        if (generation === this.generation) for (const c of patch) {
          if ('erase' in c) this.patchedIds.delete(c.id);
          else this.patchedIds.add(c.id);
        }
      } else {
        const documents = [...this.documents.values()];
        await this.storage.save({ key: this.key, version: VERSION, documents, index: JSON.stringify(this.index) });
        if (generation === this.generation) {
          this.baseIds = new Set(documents.map(d => d.id));
          this.patchedIds.clear();
        }
      }
      if (generation === this.generation) {
        this.persistedRevision = revision;
        for (const change of changes) if (this.dirty.get(change.id) === change) this.dirty.delete(change.id);
      }
    }).finally(() => {
      if (this.saving === task) this.saving = undefined;
      if (this.saveRequested) this.scheduleSave();
    });
    this.saving = task;
    return task;
  }

  private removeDocument(id: string) {
    const old = this.documents.get(id);
    if (!old) return;
    this.index.remove(old);
    this.signals.update(id, old.tags, false);
    this.dirty.set(id, { id });
    this.documents.delete(id);
    this.revision++;
  }

  async search(request: LexicalWorkerRequest): Promise<LexicalResult> {
    const key = JSON.stringify([request.database, request.scope]);
    if (key !== this.key) {
      if (request.removed !== undefined) throw new Error('BM25 增量同步缺少初始索引');
      if (this.saveTimer !== undefined) { clearTimeout(this.saveTimer); this.saveTimer = undefined; }
      this.key = key; this.generation++; this.revision = 0; this.persistedRevision = -1;
      this.ready = false; this.saveRequested = false;
      this.baseIds.clear(); this.patchedIds.clear();
      this.index = new MiniSearch(options); this.documents.clear(); this.signals = new RecallTagIndex(); this.dirty.clear();
      try {
        const saved = await this.storage.load(key);
        if (saved?.version === VERSION) {
          this.index = MiniSearch.loadJSON(saved.index, options);
          this.documents = new Map(saved.documents.map(d => [d.id, d]));
          this.baseIds = new Set(this.documents.keys());
          for (const { id, doc } of saved.changes ?? []) {
            this.patchedIds.add(id);
            const old = this.documents.get(id);
            if (old) this.index.remove(old);
            if (doc) { this.documents.set(id, doc); this.index.add(doc); }
            else this.documents.delete(id);
          }
          for (const doc of this.documents.values()) this.signals.update(doc.id, doc.tags, true);
          this.persistedRevision = 0;
        }
      } catch {
        // 损坏的派生索引可从本次有效摘要重建，不能留下半加载状态。
        this.index = new MiniSearch(options); this.documents.clear(); this.signals = new RecallTagIndex(); this.dirty.clear(); this.persistedRevision = -1;
      }
    }
    if (request.removed === undefined) {
      const present = new Set(request.documents.map(d => d.id));
      for (const id of this.documents.keys()) if (!present.has(id)) this.removeDocument(id);
    } else {
      for (const id of request.removed) this.removeDocument(id);
    }
    for (const doc of request.documents) {
      const old = this.documents.get(doc.id);
      if (old?.text === doc.text && JSON.stringify(old.tags) === JSON.stringify(doc.tags)) continue;
      this.removeDocument(doc.id);
      this.revision++;
      const stored = { ...doc };
      this.index.add(stored); this.documents.set(stored.id, stored);
      this.signals.update(doc.id, doc.tags, true);
      this.dirty.set(doc.id, { id: doc.id, doc: stored });
    }
    const excluded = new Set(request.exclude);
    const scores = new Map<string, number>();
    const seedIds = request.local?.pageRankEnabled !== false && request.topK > 0 ? new Set<string>() : undefined;
    // 原始 User 输入与改写 Q 分开检索，max 合并避免重复 Query 刷分。
    for (const query of new Set(request.queries.filter(q => q.trim()))) {
      for (const hit of this.index.search(query)) if (!excluded.has(String(hit.id)) && hit.score > 0) {
        scores.set(String(hit.id), Math.max(scores.get(String(hit.id)) || 0, hit.score));
        // 单字分词仍可直接命中，但不作为关联检索的起点。
        if (seedIds && hit.terms.some(t => /^../u.test(t))) seedIds.add(String(hit.id));
      }
    }
    const aliases = new Map<string, string>();
    const signals = this.signals.search(request.queries, request.local ?? {}, this.documents.size, excluded, seedIds);
    const { scores: tagScores, expanded, reasonsFor } = signals;
    // 多字别名可能被分成单字，扩展查询要求分词全部命中，避免仅凭一个字引入候选。
    for (const [term, label] of expanded) for (const hit of this.index.search(term, { combineWith: 'AND' })) {
      const id = String(hit.id);
      if (!excluded.has(id) && hit.score > (scores.get(id) ?? 0)) {
        aliases.set(id, label);
        scores.set(id, hit.score);
        seedIds?.add(id);
      }
    }
    for (const [id, score] of tagScores) scores.set(id, (scores.get(id) ?? 0) + score);
    const bonuses = seedIds?.size ? pageRankBonuses(scores, seedIds, this.documents, signals, excluded) : undefined;
    const ranked = [...scores].map(([id, base]) => ({ id, base, score: base + (bonuses?.get(id)?.score ?? 0) }));
    // 关联独有命中最多占四分之一（向上取整），与直接命中共用原候选上限。
    if (bonuses?.size) {
      const extra = [...bonuses].filter(([id]) => !scores.has(id))
        .sort(([a, x], [b, y]) => y.score - x.score || a.localeCompare(b)).slice(0, Math.ceil(request.topK / 4));
      for (const [id, bonus] of extra) ranked.push({ id, base: 0, score: bonus.score });
    }
    this.ready = true;
    this.scheduleSave();
    return { persistent: this.persistedRevision === this.revision, hits: ranked
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, request.topK)
      .map(({ id, score, base }) => {
        const reasons = reasonsFor(id);
        if (base > (tagScores.get(id) ?? 0)) reasons.unshift(aliases.has(id) ? '别名分词 ' + aliases.get(id) : 'BM25 分词');
        const bonus = bonuses?.get(id);
        if (bonus) {
          const { kind, term } = bonus;
          const via = kind === 'person' ? '人物 ' + term : kind === 'term' ? '概念或伏笔 ' + term
            : '事件 ' + (request.local?.events?.find(e => e.id === term)?.title ?? term);
          reasons.push(`PageRank ${via} +${bonus.score.toFixed(3)}`);
        }
        return { id, score, reasons };
      }) };
  }
}
