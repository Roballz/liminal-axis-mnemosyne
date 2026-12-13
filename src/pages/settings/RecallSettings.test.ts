import { afterEach, expect, it } from 'vitest';
import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { apiSettings, RECALL_DEFAULTS } from '@/api/settings';
import RecallSettings from './RecallSettings.vue';

const cfg = apiSettings.vector.recall;
const original = { ...cfg };
afterEach(() => { Object.assign(cfg, original); });
const render = () => renderToString(createSSRApp(RecallSettings));

it('开启全部选项后，每个召回参数只出现一次且附带实际默认值', async () => {
  cfg.rrfCount = 2;
  const html = await render();
  for (const [key, value] of Object.entries(RECALL_DEFAULTS)) {
    const parts = html.split(`name="${key}"`);
    expect(parts, key).toHaveLength(2);
    const help = parts[1].split('</p>')[0];
    expect(help, key).toContain(`默认: ${typeof value === 'boolean' ? value ? '开启' : '关闭' : value}`);
  }
});

it('两张卡片独立收起，关闭与重新开启不重置下级数值', async () => {
  Object.assign(cfg, { localContextEnabled: false, localParticipantWeight: .6, rrfCount: 1, rrfBm25Exemption: 9 });
  const rrfOnly = await render();
  expect(rrfOnly).not.toContain('name="localParticipantWeight"');
  expect(rrfOnly).not.toContain('name="rrfAssociationBoost"');
  expect(rrfOnly).toContain('name="rrfBm25Exemption"');
  Object.assign(cfg, { localContextEnabled: true, rrfContextEnabled: false });
  const localOnly = await render();
  expect(localOnly).toContain('name="localParticipantWeight"');
  expect(localOnly).not.toContain('name="rrfOtherEmbeddingThreshold"');
  expect(localOnly).not.toContain('name="rrfBm25Exemption"');
  expect(cfg).toMatchObject({ localParticipantWeight: .6, rrfBm25Exemption: 9 });
});

it('零名额隐藏对应选项，保留重新开启的入口', async () => {
  const defaults = await render();
  expect(defaults).not.toContain('name="rrfContextEnabled"');
  expect(defaults).toContain('name="rrfCount"');
  Object.assign(cfg, { fusionCandidates: 0, rrfCount: 2 });
  const noRerank = await render();
  expect(noRerank).not.toContain('name="fullTextCount"');
  expect(noRerank).toContain('name="rrfContextEnabled"');
  Object.assign(cfg, { bm25Candidates: 0, fullTextCount: 0 });
  const vectorOnly = await render();
  for (const key of ['rrfCount', 'pageRankEnabled', 'localContextEnabled', 'fusionCandidates', 'rerankThreshold'])
    expect(vectorOnly).not.toContain(`name="${key}"`);
  for (const key of ['bm25Candidates', 'fullTextCount', 'embeddingThreshold'])
    expect(vectorOnly).toContain(`name="${key}"`);
});
