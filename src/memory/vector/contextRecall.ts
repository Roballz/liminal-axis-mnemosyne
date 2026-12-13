import { nameKey, type RecallContext } from '../contextTags';
import { candidateKey, type HybridHit } from './hybrid';

export interface ContextRecallSettings {
  rrfContextEnabled: boolean;
  rrfOtherEmbeddingThreshold: number;
  rrfBm25Exemption: number;
}
export interface ContextHit extends HybridHit {
  contextPriority: boolean;
  contextReason: string;
  contextScore: number;
}
/** Only the independent RRF summary lane uses this list. Raw lists/scores stay intact. */
export function prioritizeRrf(fused: HybridHit[], lexical: HybridHit[], context: RecallContext | undefined, cfg: ContextRecallSettings, expandName?: (term: string) => string[]): ContextHit[] {
  const active = cfg.rrfContextEnabled && !!context;
  const names = new Set(active ? context.participants.flatMap(n => expandName?.(nameKey(n)) ?? [nameKey(n)]) : []);
  const exempt = new Set(names.size ? lexical.slice(0, Math.max(0, Math.floor(cfg.rrfBm25Exemption || 0))).map(candidateKey) : []);
  const threshold = Number.isFinite(cfg.rrfOtherEmbeddingThreshold) ? Math.max(0, Math.min(1, cfg.rrfOtherEmbeddingThreshold)) : .9;
  const ranked = fused.map(hit => {
    const score = hit.rrfScore ?? 0;
    if (!names.size) return { ...hit, contextPriority: true, contextScore: score,
      contextReason: active ? '人物未确定' : '未启用' };
    const tags = hit.tags;
    const present = tags?.participants?.some(n => names.has(nameKey(n)));
    const high = hit.similarity !== null && hit.similarity >= threshold;
    const lexicalTop = exempt.has(candidateKey(hit));
    const priority = !!present || !!tags?.public || high || lexicalTop;
    return { ...hit, contextPriority: priority,
      contextReason: present ? '在场人物' : tags?.public ? '公开'
        : high ? '向量高相关例外' : lexicalTop ? '本地前列例外' : tags?.participants === undefined ? '旧摘要/人物未知补位' : '其他人物补位',
      contextScore: score,
    };
  });
  // 原榜已经按 RRF 排好。仅在有在场名单时稳定地将优先项移到前面。
  return names.size ? ranked.sort((a, b) => Number(b.contextPriority) - Number(a.contextPriority)) : ranked;
}
