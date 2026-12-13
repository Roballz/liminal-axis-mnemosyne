<script setup lang="ts">
import { computed } from 'vue';
import { apiSettings, RECALL_DEFAULTS } from '@/api/settings';
import RecallNumber from './RecallNumber.vue';

const cfg = computed(() => apiSettings.vector.recall);
const local = computed(() => cfg.value.bm25Candidates > 0);
const rerank = computed(() => !local.value || cfg.value.fusionCandidates > 0);
</script>

<template>
  <div class="recall-settings">
    <section>
      <h4><span>01</span>启动条件</h4>
      <p>生成正文前，Query 模型会把当前剧情改写成检索问题。未配置模型或改写失败时跳过召回。</p>
      <RecallNumber field="minAiFloors" label="起召 AI 楼数">
        按 AI 回复数决定何时开始。调大延后，调小提前，填 0 不限楼数。窗口外没有旧楼时跳过，继承的旧档除外。
      </RecallNumber>
    </section>

    <section>
      <h4><span>02</span>检索候选</h4>
      <RecallNumber field="rerankCandidates" label="向量候选数" :min="1" :max="200">
        按语义相似度选摘要。调大能覆盖更多相近说法，调小更聚焦。关闭本地混合后直接送去重排。
      </RecallNumber>
      <RecallNumber field="bm25Candidates" label="本地混合候选数" :max="200">
        在当前聊天里按分词、人物、事件、概念和伏笔找摘要。调大能保留更多线索，调小可减少弱匹配，填 0 只用向量检索。
      </RecallNumber>
      <template v-if="local">
        <div class="option">
          <label>
            <span>PageRank 关联召回</span>
            <input v-model="cfg.pageRankEnabled" type="checkbox" role="switch" name="pageRankEnabled" />
          </label>
          <p>沿人物、事件、概念和伏笔查找两轮，补回没写查询词的前情。纯关联命中最多占本地候选数的四分之一，向上取整。
            <span>默认: {{ RECALL_DEFAULTS.pageRankEnabled ? '开启' : '关闭' }}</span></p>
        </div>
        <div class="option">
          <label>
            <span>当前场景关联加分</span>
            <input v-model="cfg.localContextEnabled" name="localContextEnabled" type="checkbox" role="switch"
              :aria-expanded="cfg.localContextEnabled" />
          </label>
          <p>两路合并前，给同场人物和相关事件加分。关闭后仍按查询中的人物、别名和事件名检索。
            <span>默认: {{ RECALL_DEFAULTS.localContextEnabled ? '开启' : '关闭' }}</span></p>
          <div v-if="cfg.localContextEnabled" class="options" role="group" aria-label="本地场景权重">
            <RecallNumber field="localParticipantWeight" label="在场人物关联权重" :max="1.8" :step=".05">
              调高更偏向当前人物也在场的旧剧情，调低可兼顾其他人的往事。填 0 取消同场加分。
            </RecallNumber>
            <RecallNumber field="rrfAssociationBoost" label="本地事件关联权重" :max=".5" :step=".05">
              调高更容易找回同一事件链的前情，调低可兼顾其他话题。填 0 取消同事件加分。
            </RecallNumber>
          </div>
        </div>
      </template>
    </section>

    <section>
      <h4><span>03</span>{{ local ? '融合与重排' : '向量候选重排' }}</h4>
      <RecallNumber v-if="local" field="fusionCandidates" label="融合后重排候选上限" :max="200">
        RRF 按两路名次合并去重。调大可比较更多候选，调小更省时，填 0 跳过重排。重点问题可额外带入邻楼。
      </RecallNumber>
      <template v-if="rerank">
        <p>重排模型会看到当前场景。Query 模型标出重点问题时，也会一并发送该问题。</p>
        <RecallNumber field="fullTextCount" label="最大原文数" :max="200">
          调大可保留更多原文细节，调小能节省上下文。填 0 只发摘要，仍会重排。
        </RecallNumber>
        <RecallNumber v-if="cfg.fullTextCount > 0" field="rerankThreshold" label="Rerank 原文阈值" :max="1" :step=".01">
          重排得分达标才发原文。调高更严格，调低更容易入选。重排失败时改看向量相似度，无向量分的只能补摘要。
        </RecallNumber>
      </template>
    </section>

    <section>
      <h4><span>04</span>分配注入名额</h4>
      <p v-if="local">先选原文，再依次从本地混合、RRF、向量候选中补选摘要，跳过已选条目。</p>
      <p v-else>先选原文，再从其余向量候选中补选摘要。</p>
      <p>注入时原文在前、摘要在后，两组各自按楼层从早到晚排列。</p>
      <RecallNumber field="finalRecallCount" label="注入总数" :max="200">
        调大可带入更多前情，调小更省上下文，填 0 不选取原文和摘要。附带的邻楼和知识库另计。
      </RecallNumber>
      <template v-if="local">
        <RecallNumber field="bm25Count" label="最大本地混合摘要数" :max="200">
          调大可多选本地摘要，调小给后续补位留出名额。填 0 只取消本地补位，仍参与融合。
        </RecallNumber>
        <RecallNumber field="rrfCount" label="最大 RRF 摘要数" :max="200">
          调大可从完整融合榜多选几条，调小给向量摘要留出名额。填 0 只关闭补位，填 1 以上可设置在场人物优先。
        </RecallNumber>
        <div v-if="cfg.rrfCount > 0" class="option">
          <label>
            <span>RRF 在场人物优先</span>
            <input v-model="cfg.rrfContextEnabled" name="rrfContextEnabled" type="checkbox" role="switch"
              :aria-expanded="cfg.rrfContextEnabled" />
          </label>
          <p>只影响 RRF 补位。同场、公开或符合任一例外的摘要优先，其余候补。关闭后按融合榜顺序选取。
            <span>默认: {{ RECALL_DEFAULTS.rrfContextEnabled ? '开启' : '关闭' }}</span></p>
          <div v-if="cfg.rrfContextEnabled" class="options" role="group" aria-label="RRF 补位例外">
            <RecallNumber field="rrfOtherEmbeddingThreshold" label="非在场摘要高相关阈值" :max="1" :step=".01">
              没有当前人物在场的摘要，向量相似度达标也可优先。调高更严格，调低更容易达标。
            </RecallNumber>
            <RecallNumber field="rrfBm25Exemption" label="本地混合例外前 N 名" :max="200">
              本地榜前 N 名也可优先。调大能保留更多跨场景线索，调小更偏向同场剧情，填 0 取消这条例外。
            </RecallNumber>
          </div>
        </div>
      </template>
      <RecallNumber field="embeddingThreshold" label="Embedding 摘要阈值" :max="1" :step=".01">
        只限制最后补入的向量摘要。调高能减少弱相关内容，调低更容易补足名额。原文、本地和 RRF 摘要不受影响。
      </RecallNumber>
      <RecallNumber field="injectionDepth" label="召回注入深度">
        数值越大，召回内容插入的位置越靠前。数值越小，越靠近最新输入，填 0 时最近。
      </RecallNumber>
    </section>
  </div>
</template>

<style scoped>
.recall-settings {
  display: grid;
  gap: 18px;
  font-size: 14px;
  color: var(--bbs-ink);
  overflow-wrap: anywhere;
}
section, .options {
  display: grid;
  min-width: 0;
  gap: 12px;
}
h4 {
  display: flex;
  gap: 8px;
  align-items: center;
  margin: 0;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--bbs-line);
  font-size: 14px;
  font-weight: 650;
}
h4 span {
  font: 600 12px/1.6 var(--bbs-font-mono);
  color: var(--bbs-ink);
  background: var(--bbs-accent-soft);
  padding: 0 6px;
  border-radius: 5px;
}
p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--bbs-ink-soft);
}
p span { white-space: nowrap; }
.option {
  padding: 6px 11px 10px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius);
  background: var(--bbs-surface-2);
}
.option label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 36px;
  font-weight: 600;
  cursor: pointer;
}
.options {
  border-top: 1px solid var(--bbs-line-strong);
  margin-top: 9px;
  padding-top: 9px;
}
input[role='switch'] {
  appearance: none;
  flex: 0 0 36px;
  height: 21px;
  margin: 0;
  padding: 3px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-ink-muted);
  cursor: pointer;
}
input[role='switch']::before {
  content: '';
  display: block;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: var(--bbs-surface);
}
input[role='switch']:checked { background: var(--bbs-accent); }
input[role='switch']:checked::before { transform: translateX(15px); }
input[role='switch']:focus-visible { outline: 2px solid var(--bbs-accent); outline-offset: 3px; }
@media (max-width: 640px) {
  .recall-settings { font-size: 13px; }
}
</style>
