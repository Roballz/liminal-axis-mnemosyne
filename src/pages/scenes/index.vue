<script setup lang="ts">
import Icon from '@/components/Icon.vue';
import SceneEditor from './SceneEditor.vue';
import { captureSceneTarget } from './editGuard';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import SummaryOnlyNotice from '@/components/SummaryOnlyNotice.vue';
import { buildSceneLocationIndex, removeScene, resolveSceneLocationId } from '@/memory/apply';
import { descendantCounts, mapLocation } from '@/memory/mapLocation';
import { buildTravelDraft, refreshSceneInjection } from '@/memory/inject';
import { derivedMeta, memory } from '@/memory/store';
import { closeBook } from '@/state/ui';
import { appendChatInput, getContext } from '@/st/context';
import { toast } from '@/st/toast';
import type { MemItem, MemScene } from '@/memory/types';
import { computed, ref, watch } from 'vue';

// 场景是从叶子摘要重放出的派生数据,手动操作写入「最新一条有效叶子」;无有效叶子时无处挂载。
const hasLeaf = computed(() => derivedMeta.hasLeaf);

/* —— 折叠状态:纯本机 UI 态,按聊天分桶存 localStorage(切走再回保持) —— */
const COLLAPSE_KEY = 'bbs.scenes.collapsed.v1';
function chatKey(): string {
  return getContext()?.getCurrentChatId?.() || '_';
}
function loadCollapsed(): Set<string> {
  try {
    const all = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}');
    return new Set<string>(Array.isArray(all[chatKey()]) ? all[chatKey()] : []);
  } catch {
    return new Set();
  }
}
// 折叠的节点 id 集合(响应式);默认全展开
const collapsed = ref<Set<string>>(loadCollapsed());
function persistCollapsed() {
  try {
    const all = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}');
    all[chatKey()] = [...collapsed.value];
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify(all));
  } catch {
    /* localStorage 不可用时静默 */
  }
}
function toggleCollapse(id: string) {
  const next = new Set(collapsed.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  collapsed.value = next; // 换引用触发响应式
  persistCollapsed();
}

/* —— 把扁平 scenes 按 parentId 组装成嵌套树,深度优先展平成带 depth 的可渲染行 —— */
interface SceneRow {
  node: MemScene;
  depth: number;
  /** 该行是否在「当前所在」的祖先脉络上(根→当前地点) */
  onCurrentPath: boolean;
  /** 是否就是当前所在地点本身 */
  isCurrent: boolean;
  /** 同级里是否最后一个(画引导线收尾用) */
  lastChild: boolean;
  /** 是否有子节点(决定是否显示折叠箭头) */
  hasChildren: boolean;
  /** 当前是否处于折叠态(子树已收起) */
  isCollapsed: boolean;
}

// One tree per published scene list. Toggling a row only changes visibility.
const directory = computed(() => buildSceneLocationIndex(memory.scenes));
const sortedChildren = computed(() => {
  const ordered = new Map<string, MemScene[]>();
  for (const [id, children] of directory.value.byParent) {
    ordered.set(id, [...children].sort((a, b) => a.createdAt - b.createdAt || a.name.localeCompare(b.name)));
  }
  return ordered;
});
const totals = computed(() => descendantCounts(directory.value.byParent));
const currentId = computed(() =>
  mapLocation(directory.value, memory.state.location || '', memory.state.locationPath)?.id ?? '',
);

// 当前所在的祖先脉络(含自身)id 集合
const currentChain = computed(() => {
  const ids = new Set<string>();
  const { byId } = directory.value;
  let cur = byId.get(currentId.value);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    ids.add(cur.id);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return ids;
});

// 所在地点变化时,自动展开新脉络一次(避免「我在哪」被折叠藏起);但只在 currentId 真的
// 变了时触发,之后用户仍能手动折叠该脉络——这正是和旧「强制展开」的关键区别。
watch(
  () => currentId.value,
  () => {
    const next = new Set(collapsed.value);
    let changed = false;
    for (const cid of currentChain.value) {
      if (next.delete(cid)) changed = true;
    }
    if (changed) {
      collapsed.value = next;
      persistCollapsed();
    }
  },
);

const rows = computed<SceneRow[]>(() => {
  const byParent = sortedChildren.value;
  const out: SceneRow[] = [];
  const walk = (parentId: string, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    children.forEach((node, i) => {
      const kids = byParent.get(node.id) ?? [];
      // onCurrentPath 仅用于主干线高亮;折叠完全由用户的 collapsed 决定(不再强制展开,
      // 否则「所在」脉络上的行点了收不起来)。脉络变化时由 watch 自动展开一次,见下方。
      const onCurrentPath = currentChain.value.has(node.id);
      const isCollapsed = kids.length > 0 && collapsed.value.has(node.id);
      out.push({
        node,
        depth,
        onCurrentPath,
        isCurrent: node.id === currentId.value,
        lastChild: i === children.length - 1,
        hasChildren: kids.length > 0,
        isCollapsed,
      });
      if (!isCollapsed) walk(node.id, depth + 1); // 折叠则跳过整段子树
    });
  };
  walk('', 0); // 根 = parentId 为空
  return out;
});

// 存放在某地点的物品:先解析到唯一 sceneId,避免子地点误挂到所有祖先/旁支。
const sceneItems = computed(() => {
  const index = directory.value;
  const out = new Map<string, MemItem[]>();
  for (const item of memory.items) {
    if (item.carried !== false || !item.location) continue;
    const sceneId = resolveSceneLocationId(memory.scenes, item.location, index);
    if (!sceneId) continue;
    const arr = out.get(sceneId) ?? [];
    arr.push(item);
    out.set(sceneId, arr);
  }
  return out;
});

function itemsAt(node: MemScene) {
  return sceneItems.value.get(node.id) ?? [];
}

const editing = ref<{ node?: MemScene } | null>(null);

/* —— 删除确认(连带子级)—— */
const removing = ref<MemScene | null>(null);
let removalValid: ReturnType<typeof captureSceneTarget> | undefined;
function askRemove(node: MemScene) {
  removalValid = captureSceneTarget(node);
  removing.value = node;
}
function confirmRemove() {
  const node = removing.value;
  if (!node || !removalValid?.(directory.value.byId.get(node.id))) {
    toast('聊天、楼层或地点已变化，请重新选择要删除的地点。', 'warning');
  } else if (removeScene(node.path)) refreshSceneInjection();
  removalValid = undefined;
  removing.value = null;
}
const removeChildCount = computed(() => removing.value ? totals.value.get(removing.value.id) ?? 0 : 0);

/* —— 前往地点:只生成草稿,不提前修改派生状态 —— */
const traveling = ref<MemScene | null>(null);
function askTravel(node: MemScene) {
  traveling.value = node;
}
function confirmTravel() {
  const target = traveling.value;
  if (!target) return;
  if (!appendChatInput(buildTravelDraft(target))) {
    toast('无法写入 ST 输入框', 'error');
    return;
  }
  traveling.value = null;
  closeBook();
  toast('前往地点草稿已填入输入框', 'success');
}
</script>

<template>
  <section class="bbs-page">
    <div class="bbs-section-head">
      <h2 class="bbs-title bbs-title-sub">场景</h2>
      <button
        class="bbs-add-mini"
        type="button"
        :disabled="!hasLeaf"
        :title="hasLeaf ? '手动添加地点' : '需先有摘要才能手动添加'"
        @click="editing = {}"
      >
        <Icon name="plus" />
      </button>
    </div>
    <SummaryOnlyNotice subject="地点、场景层级与当前位置" />

    <details v-if="memory.sceneDrafts.length" class="bbs-scene-drafts">
      <summary>可取回的地图总览（{{ memory.sceneDrafts.length }}）</summary>
      <p>原地点缺失或合并时有不同的总览。以下原稿仅供复制，不会注入。</p>
      <label v-for="(draft, i) in memory.sceneDrafts" :key="i" class="bbs-modal-field">
        {{ draft.path.join(' › ') }}
        <textarea readonly rows="4" class="bbs-input" :value="draft.text"></textarea>
      </label>
    </details>
    <hr class="bbs-rule" />

    <TransitionGroup v-if="rows.length" tag="div" name="scene" class="bbs-scene-tree">
      <div
        v-for="r in rows"
        :key="r.node.id"
        class="bbs-scene-row"
        :class="{ 'is-current': r.isCurrent, 'on-path': r.onCurrentPath }"
        :style="{ '--depth': r.depth }"
      >
        <!-- 层级引导轨:每级一条细竖线,在当前脉络上点亮成主干 -->
        <span v-for="d in r.depth" :key="d" class="bbs-scene-rail" :class="{ active: r.onCurrentPath && d <= r.depth }"></span>

        <!-- 有子节点的整张卡片可点折叠(含描述/物品区);叶子卡不可点。操作按钮 @click.stop 不触发 -->
        <div
          class="bbs-scene-card"
          :class="{ clickable: r.hasChildren }"
          @click="r.hasChildren && toggleCollapse(r.node.id)"
        >
          <div class="bbs-scene-head">
            <span
              v-if="r.hasChildren"
              class="bbs-scene-toggle"
              :class="{ collapsed: r.isCollapsed }"
              :title="r.isCollapsed ? '展开下属地点' : '收起下属地点'"
            >
              <Icon name="chevron" />
            </span>
            <span class="bbs-scene-name">{{ r.node.name }}</span>
            <span v-if="r.node.position" class="bbs-scene-count">{{ r.node.position }}</span>
            <span v-if="r.isCurrent" class="bbs-scene-here"><Icon name="scenes" />所在</span>
            <span v-else-if="r.isCollapsed" class="bbs-scene-count">{{ '+' + totals.get(r.node.id) }}</span>
            <span class="bbs-scene-acts">
              <button v-if="!r.isCurrent" class="bbs-item-act" type="button" title="前往" @click.stop="askTravel(r.node)"><Icon name="navigate" /></button>
              <button class="bbs-item-act" type="button" title="编辑" @click.stop="editing = { node: r.node }"><Icon name="edit" /></button>
              <button class="bbs-item-act bbs-item-del" type="button" title="删除" @click.stop="askRemove(r.node)"><Icon name="trash" /></button>
            </span>
          </div>
          <p v-if="r.node.desc" class="bbs-scene-desc">{{ r.node.desc }}</p>
          <div v-if="itemsAt(r.node).length" class="bbs-scene-items">
            <span v-for="it in itemsAt(r.node)" :key="it.id" class="bbs-scene-chip">
              <Icon name="items" />{{ it.name }}<i v-if="typeof it.qty === 'number'">×{{ it.qty }}</i>
            </span>
          </div>
        </div>
      </div>
    </TransitionGroup>

    <div v-else class="bbs-empty">
      <span class="bbs-empty-icon"><Icon name="scenes" /></span>
      <p>还没有去过的地点。摘要时会记下走过的场景,也可点右上角「+」手动添加。</p>
    </div>

    <SceneEditor v-if="editing" :node="editing.node" :current-id="currentId" @close="editing = null" />

    <ConfirmDialog
      :open="!!traveling"
      title="前往地点"
      confirm-text="填入输入框"
      confirm-icon="navigate"
      @update:open="v => { if (!v) traveling = null; }"
      @confirm="confirmTravel"
      @cancel="traveling = null"
    >
      确定前往「{{ traveling?.path.join(' › ') }}」？将按抵达后的地点状态生成草稿；不会自动发送，也不会提前修改记忆。输入框已有内容时会追加在末尾。
    </ConfirmDialog>

    <ConfirmDialog
      :open="!!removing"
      title="删除地点"
      tone="danger"
      confirm-text="删除"
      confirm-icon="trash"
      @update:open="v => { if (!v) removing = null; }"
      @confirm="confirmRemove"
      @cancel="removing = null"
    >
      删除「{{ removing?.name }}」<template v-if="removeChildCount">,及其下属 {{ removeChildCount }} 个地点</template>。此操作写入最新摘要,删除楼层可回退。
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.bbs-scene-drafts { max-height: 38%; overflow: auto; flex-shrink: 0; color: var(--bbs-ink-muted); font-size: 13px; }
.bbs-scene-drafts summary { cursor: pointer; }
.bbs-scene-drafts textarea { width: 100%; }
.bbs-page {
  height: 100%;
  display: flex;
  flex-direction: column;
}

/* —— 嵌套树:层级引导轨是这页的标识元素 —— */
.bbs-scene-tree {
  display: flex;
  flex-direction: column;
  gap: 6px;
  position: relative; /* 作离场行 position:absolute 的定位上下文 */
}
.bbs-scene-row {
  display: flex;
  align-items: stretch;
}

/* 展开/收起动画:进出淡入淡出 + 轻微上滑;留下的行用 move 平滑补位。
   用比 --bbs-dur(0.28s) 更快的 0.16s,折叠交互要干脆。 */
.scene-enter-active,
.scene-leave-active {
  transition: opacity 0.16s var(--bbs-ease), transform 0.16s var(--bbs-ease);
}
.scene-enter-from,
.scene-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}
/* 离场的行脱离文档流,避免它占位导致下方行不平滑补位 */
.scene-leave-active {
  position: absolute;
  width: 100%;
}
.scene-move {
  transition: transform 0.16s var(--bbs-ease);
}
/* 每级一条 14px 宽的轨道槽,中间一条 hairline 竖线 */
.bbs-scene-rail {
  flex: 0 0 14px;
  position: relative;
}
.bbs-scene-rail::before {
  content: '';
  position: absolute;
  left: 6px;
  top: -6px; /* 接上一行的间隙,连成贯穿线 */
  bottom: -6px;
  width: 1px;
  background: var(--bbs-line);
}
/* 当前所在脉络:轨道点亮成主干 */
.bbs-scene-rail.active::before {
  background: var(--bbs-accent);
  opacity: 0.55;
  width: 2px;
  left: 5px;
}

.bbs-scene-card {
  flex: 1 1 auto;
  min-width: 0;
  padding: 9px 12px;
  border: 1px solid var(--bbs-line);
  border-radius: var(--bbs-radius);
  background: var(--bbs-surface);
  transition: border-color var(--bbs-dur) var(--bbs-ease), background var(--bbs-dur) var(--bbs-ease);
}
/* 当前所在地点本身:实心强调,作脉络的终点 */
.bbs-scene-row.is-current .bbs-scene-card {
  border-color: var(--bbs-accent);
  background: var(--bbs-accent-soft);
}
.bbs-scene-head {
  display: flex;
  align-items: center;
  gap: 8px;
}
/* 有子节点的卡片:整卡可点折叠,光标提示 + hover 时箭头变深 */
.bbs-scene-card.clickable {
  cursor: pointer;
}
.bbs-scene-card.clickable:hover .bbs-scene-toggle {
  color: var(--bbs-ink);
}
/* 折叠箭头:展开时朝下(chevron 原样),折叠时朝右(-90°)。纯视觉指示,点击由整行承接。 */
.bbs-scene-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 18px;
  height: 18px;
  margin-right: -2px;
  color: var(--bbs-ink-muted);
  font-size: 13px;
  transition: transform 0.16s var(--bbs-ease), color var(--bbs-dur) var(--bbs-ease);
}
.bbs-scene-toggle.collapsed {
  transform: rotate(-90deg);
}
/* 折叠态:显示隐藏的后代数 */
.bbs-scene-count {
  flex: 0 0 auto;
  font-size: 11px;
  font-family: var(--bbs-font-mono);
  color: var(--bbs-ink-muted);
  padding: 0 6px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-surface-2);
}
.bbs-scene-name {
  font-family: var(--bbs-font-mono);
  font-size: 14px;
  font-weight: 600;
  color: var(--bbs-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bbs-scene-here {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: 0 0 auto;
  font-size: 11px;
  padding: 1px 7px 1px 5px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-accent);
  color: var(--bbs-accent-ink);
  letter-spacing: 0.02em;
}
.bbs-scene-acts {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
}
.bbs-scene-desc {
  margin: 5px 0 0;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--bbs-ink-soft);
}
.bbs-scene-items {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.bbs-scene-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: var(--bbs-radius-pill);
  background: var(--bbs-surface-2);
  color: var(--bbs-ink-muted);
}
.bbs-scene-chip i {
  font-style: normal;
  color: var(--bbs-accent);
}

/* 复用 items 页的行内操作按钮样式(scoped 不继承,这里重声明同款) */
.bbs-item-act {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--bbs-radius-sm);
  background: transparent;
  color: var(--bbs-ink-muted);
  cursor: pointer;
  font-size: 14px;
}
.bbs-item-act:hover {
  background: var(--bbs-surface-2);
  color: var(--bbs-ink);
}
.bbs-item-del:hover {
  color: var(--bbs-danger);
}
.bbs-empty {
  flex: 1;
}
</style>
