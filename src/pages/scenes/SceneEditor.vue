<script setup lang="ts">
import { computed, ref, toRaw } from 'vue';
import Icon from '@/components/Icon.vue';
import ModalMask from '@/components/ModalMask.vue';
import { appendOpToLatestLeaf, buildSceneLocationIndex, sceneId } from '@/memory/apply';
import { directions, positions, sceneRelations } from '@/memory/sceneMap';
import { buildSceneOverviewDraft } from '@/memory/sceneContext';
import { captureSceneTarget } from './editGuard';
import { compareSceneDraft, refreshSceneInjection } from '@/memory/inject';
import { memory } from '@/memory/store';
import type { MemScene, SceneLinkDelta, SceneOp, SceneRelation } from '@/memory/types';
import { toast } from '@/st/toast';
import ScenePicker, { type PlaceOption } from './ScenePicker.vue';

const props = defineProps<{ node?: MemScene; currentId: string }>();
const emit = defineEmits<{ close: [] }>();
const node = props.node;
const matchesTarget = captureSceneTarget(node);
const originalText = node?.overview?.text ?? '';
const originalEnabled = node?.overview?.enabled ?? false;
const warn = (text: string) => toast(text, 'warning');

// Recheck at both actions, never on keystrokes. Retain the input on a conflict.
function stillEditing() {
  if (!matchesTarget(node && byId.value.get(node.id))) {
    warn('聊天、楼层或地点已变化。请先复制需要保留的文字，再重新打开编辑。');
    return false;
  }
  return true;
}
const title = node ? '编辑地点' : '添加地点';
const name = ref(node?.name ?? '');
const parentId = ref(node?.parentId ?? props.currentId);
const desc = ref(node?.desc ?? '');
const position = ref(node?.position ?? '');
const overviewEnabled = ref(originalEnabled);
const overviewText = ref(originalText);
const overviewDraft = ref<string | null>(null);
const comparison = ref<ReturnType<typeof compareSceneDraft>>();
function compareDraft() {
  if (node && overviewDraft.value && stillEditing()) comparison.value = compareSceneDraft(node.id, overviewDraft.value);
}
function makeOverviewDraft() {
  if (!node || !stillEditing()) return;
  const index = buildSceneLocationIndex(toRaw(memory.scenes));
  const region = index.byId.get(node.id);
  if (!region) return;
  comparison.value = undefined;
  overviewDraft.value = buildSceneOverviewDraft(index, region);
}
const original = node ? sceneRelations(toRaw(memory.scenes), node.id) : new Map<string, SceneRelation>();
const byId = computed(() => new Map(memory.scenes.map(s => [s.id, s])));
const targets = computed<PlaceOption[]>(() => {
  const list = memory.scenes.filter(s => s.id !== node?.id).map(s => ({
    id: s.id, name: s.name, trail: s.path.slice(0, -1).join(' › '), search: s.path.join('/').toLowerCase(),
  }));
  return list.sort((a, b) => a.search.localeCompare(b.search));
});
const parents = computed(() => [
  { id: '', name: '（顶级地点）', trail: '', search: '顶级地点' },
  ...targets.value.filter(o => !node || !o.id.startsWith(node.id + '/')),
]);
let serial = 0;
function makeRow(id = '', data: SceneRelation = {}) {
  return {
    key: ++serial, id, dir: data.dir ?? '', rel: data.rel ?? '', via: data.via ?? '',
    condition: data.condition ?? '', kind: data.kind ?? '普通', way: data.way ?? '双向',
    closed: data.closed ?? false,
  };
}
const rows = ref([...original].map(([id, link]) => makeRow(id, link)));
function relation(row: ReturnType<typeof makeRow>): SceneRelation {
  const patch: SceneRelation = {};
  if (row.dir) patch.dir = row.dir;
  if (row.rel === '相邻' || row.rel === '连通' || row.rel === '相邻且连通') patch.rel = row.rel;
  if (row.kind !== '普通') patch.kind = row.kind;
  if (row.via.trim()) patch.via = row.via.trim();
  if (row.condition.trim()) patch.condition = row.condition.trim();
  if (row.rel.includes('连通')) {
    if (row.way !== '双向') patch.way = row.way;
    if (row.closed) patch.closed = true;
  }
  return patch;
}
const valid = computed(() => name.value.trim() && (desc.value.trim() || (node && !node.desc)));
function save() {
  if (!valid.value || !stillEditing()) return;
  if (name.value.trim() !== node?.name && name.value.includes('/')) return warn('地点名称不能包含半角 /，请改用全角 ／。');
  const parent = byId.value.get(parentId.value);
  if (parentId.value && !parent) {
    return warn('聊天或地点已变化，请重新打开编辑。');
  }
  const path = [...(parent?.path ?? []), name.value.trim()];
  const id = sceneId(path);
  if (node?.id !== id && byId.value.has(id)) return warn('该路径下已有同名地点，请直接编辑。');
  if (node && id.startsWith(node.id + '/')) return warn('不能移到自己的下级地点。');
  const seen = new Set<string>();
  const links: SceneLinkDelta[] = [];
  for (const row of rows.value) {
    const target = byId.value.get(row.id);
    if (!target || row.id === node?.id) return warn('请选择有效的关联地点。');
    if (seen.has(row.id)) return warn('同一地点只填一行，可选择“相邻且连通”。');
    seen.add(row.id);
    const data = relation(row);
    if (!data.rel && !data.dir) return warn('请至少填写相对方位或关系。');
    const before = original.get(row.id);
    if (!before || JSON.stringify(data) !== JSON.stringify(relation(makeRow(row.id, before)))) {
      links.push({ to: target.path.join(' › '), targetId: target.id, ...data, replace: true });
    }
  }
  for (const targetId of original.keys()) {
    if (seen.has(targetId)) continue;
    const target = byId.value.get(targetId);
    if (target) links.push({ to: target.path.join(' › '), targetId, remove: true });
  }
  const overviewChanged = overviewEnabled.value !== originalEnabled || overviewText.value.trim() !== originalText;
  const patch = {
    ...(overviewChanged ? { overview: { enabled: overviewEnabled.value, text: overviewText.value.trim() } } : {}),
    ...(desc.value.trim() && desc.value.trim() !== node?.desc ? { desc: desc.value.trim() } : {}),
    ...(position.value !== (node?.position ?? '') ? { position: position.value } : {}),
    ...(links.length ? { links } : {}),
  };
  const ops: SceneOp[] = [];
  // Apply edits to the original endpoints first; then move the subtree, including both ends.
  if (Object.keys(patch).length) ops.push({ op: node ? 'update' : 'add', path: node ? [...node.path] : path, ...patch });
  if (node && id !== node.id) ops.push({ op: 'reparent', node: [...node.path], newPath: path, followLocations: true });
  if (ops.length && !appendOpToLatestLeaf({ scenes: { ops } })) return warn('保存失败，请确认当前聊天已有有效摘要。');
  if (ops.length) refreshSceneInjection();
  emit('close');
}
</script>

<template>
  <ModalMask open @close="emit('close')">
    <div class="bbs-modal scene-editor" role="dialog" aria-modal="true" :aria-label="title">
      <header class="bbs-modal-head">
        <span class="bbs-modal-title">{{ title }}</span>
        <button type="button" class="plain" title="关闭" @click="emit('close')"><Icon name="close" /></button>
      </header>
      <p v-if="node" class="crumb">{{ node.path.join(' › ') }}</p>
      <div class="split">
        <label class="bbs-modal-field">
          <span class="bbs-modal-label">名称</span>
          <input v-model="name" type="text" class="bbs-input" placeholder="地点名称" />
        </label>
        <label class="bbs-modal-field">
          <span class="bbs-modal-label">区域内方位</span>
          <select v-model="position" class="bbs-input">
            <option value="">未指定</option>
            <option v-for="p in positions" :key="p">{{ p }}</option>
          </select>
        </label>
      </div>
      <div class="bbs-modal-field">
        <span class="bbs-modal-label">上级地点{{ node ? '（修改时连同下级一起移动）' : '' }}</span>
        <ScenePicker v-model="parentId" :options="parents" label="上级地点" />
      </div>
      <label class="bbs-modal-field">
        <span class="bbs-modal-label">描述{{ !node || node.desc ? '（必填）' : '' }}</span>
        <textarea v-model="desc" class="bbs-input" rows="2" placeholder="地点用途与特征"></textarea>
      </label>
      <section class="relations">
        <label class="closed">
          <input v-model="overviewEnabled" type="checkbox" />区域总览
        </label>
        <p>位于本地点或下级时，用保存的总览替换此区域的简略目录。关闭或留空时仍显示目录，关闭不会清除文字。</p>
        <template v-if="overviewEnabled">
          <textarea v-model="overviewText" class="bbs-input" rows="5" aria-label="区域地图总览" placeholder="写下区域布局、入口和常用通路"></textarea>
          <button v-if="node" type="button" class="bbs-btn add" @click="makeOverviewDraft">从已保存地图生成草稿</button>
          <template v-if="overviewDraft !== null">
            <p v-if="!overviewDraft">暂无可生成的地点或公开关系。</p>
            <template v-else>
              <p>草稿 {{ overviewDraft.length }} 字，当前编辑框 {{ overviewText.length }} 字。可精简后再保存。</p>
              <button v-if="!comparison" type="button" class="bbs-btn add" @click="compareDraft">比较当前地图注入长度</button>
              <p v-else-if="comparison.changed">按当前位置计算，整张地图从 {{ comparison.before }} 字变为 {{ comparison.after }} 字。</p>
              <p v-else>采用草稿后，当前位置的地图内容不变。</p>
              <textarea :value="overviewDraft" class="bbs-input" rows="4" readonly aria-label="地图总览草稿预览"></textarea>
              <button type="button" class="bbs-btn add" @click="overviewText = overviewDraft; overviewDraft = null">{{ overviewText.trim() ? '用草稿替换编辑框' : '把草稿填入编辑框' }}</button>
            </template>
            <p>草稿只取结构化地点和公开关系，不复制自由描述，不带标为隐蔽或秘密的关系，但仍列出地点名。确认后才填入，保存后才注入。</p>
          </template>
        </template>
      </section>
      <div class="relations">
        <strong>空间关系</strong>
        <p>每个地点只填一行，两端共享。方位指对方相对这里的位置。</p>
        <div v-for="(row, i) in rows" :key="row.key" class="relation">
          <div class="target">
            <ScenePicker v-model="row.id" :options="targets" label="关联地点" />
            <button type="button" class="plain remove" title="移除双方关系" @click="rows.splice(i,1)"><Icon name="trash" /></button>
          </div>
          <div class="pair">
            <select v-model="row.dir" aria-label="相对方位" class="bbs-input">
              <option value="">方位未知</option>
              <option v-for="d in directions" :key="d" :value="d">{{ d }}{{ ['上','下'].includes(d) ? '方' : '侧' }}</option>
            </select>
            <select v-model="row.rel" aria-label="关系" class="bbs-input">
              <option value="">仅方位</option>
              <option>相邻</option><option>连通</option><option>相邻且连通</option>
            </select>
          </div>
          <details>
            <summary>详情{{ row.kind !== '普通' ? ' · ' + row.kind : '' }}{{ row.closed && row.rel.includes('连通') ? ' · 已封闭' : '' }}</summary>
            <input v-model="row.via" class="bbs-input" placeholder="通路说明（建议写明地名）" aria-label="通路说明" />
            <input v-model="row.condition" class="bbs-input" placeholder="通行条件" aria-label="通行条件" />
            <div class="pair">
              <select v-model="row.kind" aria-label="特殊属性" class="bbs-input">
                <option>普通</option><option>隐蔽</option><option>秘密</option>
              </select>
              <select v-if="row.rel.includes('连通')" v-model="row.way" aria-label="通行方向" class="bbs-input">
                <option>双向</option><option value="单向">仅可前往</option><option value="反向">仅可返回</option>
              </select>
            </div>
            <label v-if="row.rel.includes('连通')" class="closed"><input v-model="row.closed" type="checkbox" />通路已封闭</label>
          </details>
        </div>
        <button type="button" class="bbs-btn add" :disabled="!targets.length" @click="rows.push(makeRow())">＋ 添加关联地点</button>
      </div>
      <footer class="bbs-modal-foot">
        <button type="button" class="bbs-btn" @click="emit('close')">取消</button>
        <button type="button" class="bbs-btn bbs-btn-primary" :disabled="!valid" @click="save">{{ node ? '保存' : '添加' }}</button>
      </footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.scene-editor { gap: 10px; font-size: 13px; color: var(--bbs-ink); }
.scene-editor > * { flex-shrink: 0; }
.scene-editor .bbs-input { min-width: 0; box-sizing: border-box; }
.scene-editor textarea { resize: vertical; }
.split, .pair, .target { display: grid; gap: 7px; grid-template-columns: minmax(0, 1fr) minmax(95px, 35%); }
.pair { grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr); }
.target { grid-template-columns: minmax(0, 1fr) 28px; }
.crumb, .relations p { margin: 0; font-size: 12px; color: var(--bbs-ink-muted); overflow-wrap: anywhere; }
.plain { color: var(--bbs-ink-muted); background: none; border: 0; cursor: pointer; padding: 5px; }
.remove { color: var(--bbs-danger); }
.relations { display: grid; gap: 7px; grid-template-columns: minmax(0, 1fr); padding-top: 8px; border-top: 1px solid var(--bbs-line); }
.relation { display: grid; gap: 7px; grid-template-columns: minmax(0, 1fr); padding: 9px; border: 1px solid var(--bbs-line); border-radius: var(--bbs-radius); background: var(--bbs-surface-2); }
.add { justify-content: center; }
summary { cursor: pointer; color: var(--bbs-accent); font-size: 12px; }
details > :not(summary) { margin-top: 7px; }
.closed { display: flex; gap: 5px; align-items: center; }
</style>
