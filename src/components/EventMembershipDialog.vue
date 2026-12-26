<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import ModalMask from './ModalMask.vue';
import { closeBook } from '@/state/ui';
import { membershipSession, membershipUi, closeMemberships, commitMembershipSelection, membershipSelected, membershipPicking, toggleMembershipRow } from '@/mnemosyne/event-membership-ui';
import { parseFloorRanges, type MemberAction, type MembershipRequest } from '@/mnemosyne/event-memberships';
const session = membershipSession;
const form = ref<HTMLElement | null>(null);
const range = ref(''), keyword = ref(''), chainQuery = ref(''), newTitle = ref('');
const chainStatus = ref<'unfinished' | 'resolved'>('unfinished');
const creating = ref(false), rowPage = ref(0), chainPage = ref(0);
const selected = membershipSelected, selectedChains = ref(new Set<string>());
const pageSize = 20;
const actions: { id: MemberAction; label: string }[] = [
  { id: 'split', label: '拆分到新链' }, { id: 'move', label: '移动' }, { id: 'copy', label: '复制' },
  { id: 'merge', label: '合并其他链' }, { id: 'unlink', label: '解除关联' },
];
const action = ref<MemberAction>('split'), confirming = ref(false);
const deleteConfirmed = ref(false);
const managing = computed(() => session.value?.mode === 'manage');
const merging = computed(() => managing.value && action.value === 'merge');
const unlinking = computed(() => managing.value && action.value === 'unlink');
const byChain = computed(() => new Map(session.value?.cards.map(card => [card.chain.id, card])));
const currentChain = computed(() => byChain.value.get(session.value?.target ?? ''));
const currentIds = computed(() => new Set(currentChain.value?.members.map(member => member.memory)));
const availableRows = computed(() => {
  const rows = session.value?.rows ?? [];
  return managing.value ? rows.filter(row => currentIds.value.has(row.id)) : rows;
});
const selectable = computed(() => new Set(session.value?.rows.filter(row => row.valid).map(row => row.id)));
const chainChoices = computed(() => session.value?.cards.filter(card => !managing.value || card.chain.id !== session.value?.target) ?? []);
const showChains = computed(() => !managing.value || !unlinking.value && action.value !== 'split');
const multiChain = computed(() => session.value?.mode === 'single' || merging.value);
const actionLabel = computed(() => actions.find(entry => entry.id === action.value)!.label);
const heading = computed(() => managing.value ? '批量管理成员' : session.value?.mode === 'single' ? '管理事件链关联' : '批量加入事件链');
function switchAction(next: MemberAction) {
  if (membershipUi.saving || action.value === next) return;
  // Never carry a destination over as a source or vice versa.
  if (next === 'merge' || merging.value || next === 'split' || next === 'unlink') selectedChains.value = new Set();
  action.value = next;
  if (next !== 'unlink') selected.value = new Set([...selected.value].filter(id => selectable.value.has(id)));
  chainPage.value = 0; confirming.value = false; membershipUi.error = '';
}
let returnFocus: HTMLElement | null = null;
watch(session, async value => {
  if (!value) { returnFocus?.isConnected && returnFocus.focus({ preventScroll: true }); return; }
  returnFocus = typeof document === 'undefined' ? null : (document.activeElement?.shadowRoot?.activeElement ?? document.activeElement) as HTMLElement;
  range.value = keyword.value = chainQuery.value = newTitle.value = '';
  action.value = value.mode === 'manage' && !value.cards.find(card => card.chain.id === value.target)?.members.length ? 'merge' : 'split';
  confirming.value = false;
  creating.value = false; chainStatus.value = 'unfinished'; rowPage.value = chainPage.value = 0;
  selected.value = new Set(value.mode === 'single' ? value.rows.map(row => row.id) : []);
  selectedChains.value = new Set(value.mode === 'single'
    ? value.cards.filter(card => card.members.some(member => member.memory === value.rows[0].id)).map(card => card.chain.id)
    : value.mode === 'bulk' && value.target ? [value.target] : []);
  await nextTick(); form.value?.focus({ preventScroll: true });
});
watch(membershipPicking, async picking => {
  if (!picking && session.value) { await nextTick(); form.value?.focus({ preventScroll: true }); }
});
watch([range, keyword], () => { rowPage.value = 0; });
watch([chainQuery, chainStatus], () => { chainPage.value = 0; });
const rowSearch = computed(() => availableRows.value.map(row => ({ row,
  text: row.text.toLocaleLowerCase(), time: row.time.toLocaleLowerCase() })));
const chainSearch = computed(() => chainChoices.value.map(card => ({ card,
  text: card.meta.title.toLocaleLowerCase() })));
const filter = computed(() => {
  try {
    const floors = parseFloorRanges(range.value, (session.value?.view.refs.length ?? 1) - 1);
    const q = keyword.value.trim().toLocaleLowerCase();
    const rows = q ? rowSearch.value.filter(({ row, text, time }) => (!floors || floors.has(row.floor)) &&
      (text.includes(q) || time.includes(q))).map(({ row }) => row)
      : availableRows.value.filter(row => !floors || floors.has(row.floor));
    return { error: '', rows };
  } catch (error) { return { error: (error as Error).message, rows: [] }; }
});
const pageRows = computed(() => filter.value.rows.slice(rowPage.value * pageSize, (rowPage.value + 1) * pageSize));
const chainRows = computed(() => {
  const query = chainQuery.value.trim().toLocaleLowerCase();
  const matches = query ? chainSearch.value.filter(item => item.text.includes(query)).map(item => item.card) : chainChoices.value;
  return matches.filter(card => (card.meta.status === 'resolved') === (chainStatus.value === 'resolved'));
});
const pageChains = computed(() => chainRows.value.slice(chainPage.value * pageSize, (chainPage.value + 1) * pageSize));

const allowed = computed(() => session.value?.mode !== 'single' || !!session.value.rows[0]?.valid);
const initialChains = computed(() => new Set(session.value?.mode === 'single'
  ? session.value.cards.filter(card => card.members.some(member => member.memory === session.value!.rows[0].id)).map(card => card.chain.id) : []));
const chosenCards = computed(() => [...selectedChains.value].flatMap(id => byChain.value.get(id) ?? []));
const mergeSet = computed(() => {
  const ids = new Set<string>();
  let links = 0;
  for (const card of chosenCards.value) for (const member of card.members) { ids.add(member.memory); links++; }
  return { ids, links };
});
const picked = computed(() => merging.value ? mergeSet.value.ids : selected.value);
// Include previous pages and selections hidden by later filters. Render one
// compact string on confirmation, even for a chain with thousands of floors.
const pickedFloors = computed(() => {
  const ids = picked.value;
  const floors = (session.value?.rows ?? []).filter(row => ids.has(row.id)).map(row => row.floor).sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < floors.length; i++) {
    const start = floors[i];
    while (floors[i + 1] === floors[i] + 1) i++;
    ranges.push(start === floors[i] ? `#${start}` : `#${start}–#${floors[i]}`);
  }
  return ranges.join('、');
});
const destination = computed(() => merging.value ? currentChain.value : chosenCards.value[0]);
const destinationIds = computed(() => new Set(destination.value?.members.map(m => m.memory)));
const counts = computed(() => {
  if (session.value?.mode === 'single') {
    const already = [...selectedChains.value].filter(id => initialChains.value.has(id)).length;
    return { added: selectedChains.value.size - already + Number(creating.value && !!newTitle.value.trim()),
      removed: initialChains.value.size - already, already };
  }
  const already = [...picked.value].filter(id => destinationIds.value.has(id)).length;
  const hasDestination = destination.value || (creating.value || managing.value && action.value === 'split') && newTitle.value.trim();
  const removed = !managing.value || action.value === 'copy' ? 0 : merging.value ? mergeSet.value.links : picked.value.size;
  return { added: hasDestination ? picked.value.size - already : 0, removed, already };
});
const invalidSelection = computed(() => managing.value && !unlinking.value && [...picked.value].some(id => !selectable.value.has(id)));
const canSave = computed(() => {
  if (!session.value || membershipUi.saving || !merging.value && filter.value.error || !picked.value.size || invalidSelection.value) return false;
  if (merging.value && confirming.value && !deleteConfirmed.value) return false;
  const titleOK = !!newTitle.value.trim() && newTitle.value.trim().length <= 300;
  if (managing.value) {
    if (action.value === 'split') return titleOK;
    if (unlinking.value) return true;
    if (!chosenCards.value.length) return false;
    return merging.value || chosenCards.value.length === 1 && (action.value !== 'copy' || counts.value.added > 0);
  }
  return (!creating.value || titleOK) && (session.value.mode === 'single' || creating.value || selectedChains.value.size === 1)
    && counts.value.added + counts.value.removed + counts.value.already > 0;
});
function toggleRow(id: string) {
  if (membershipUi.saving) return;
  toggleMembershipRow(id);
}
function selectRows(all: boolean) {
  const next = new Set(selected.value);
  for (const row of (all ? filter.value.rows : pageRows.value)) if (row.valid || unlinking.value) next.add(row.id);
  selected.value = next;
}
function toggleChain(id: string) {
  if (membershipUi.saving) return;
  if (!multiChain.value) { selectedChains.value = new Set([id]); creating.value = false; return; }
  const next = new Set(selectedChains.value); next.has(id) ? next.delete(id) : next.add(id); selectedChains.value = next;
}
function toggleCreate() {
  creating.value = !creating.value;
  if (creating.value && session.value?.mode === 'bulk') selectedChains.value = new Set();
}
async function save() {
  if (!canSave.value || !session.value) return;
  let request: MembershipRequest;
  if (managing.value) {
    if (!confirming.value) {
      deleteConfirmed.value = false;
      confirming.value = true;
      await nextTick(); form.value?.focus({ preventScroll: true }); return;
    }
    const current = session.value.target!;
    request = { mode: action.value, memories: [...picked.value],
      sourceIds: merging.value ? [...selectedChains.value] : [current],
      eventIds: merging.value ? [current] : [...selectedChains.value],
      ...(action.value === 'split' ? { newTitle: newTitle.value.trim() } : {}) };
  } else {
    request = { mode: session.value.mode === 'single' ? 'replace' : 'add', memories: [...selected.value],
      eventIds: [...selectedChains.value], ...(creating.value ? { newTitle: newTitle.value } : {}) };
  }
  await commitMembershipSelection(request);
}
function keyboard(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMemberships(); return; }
  if (event.key !== 'Tab') return;
  const elements = [...(form.value?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),[tabindex="0"]') ?? [])];
  const first = elements[0], last = elements.at(-1), active = form.value?.getRootNode() as Document | ShadowRoot;
  if (!first || !last) { event.preventDefault(); return; }
  if (event.shiftKey && (active.activeElement === first || active.activeElement === form.value)) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && (active.activeElement === last || active.activeElement === form.value)) { event.preventDefault(); first.focus(); }
}
</script>
<template>
  <ModalMask :open="!!session && !membershipPicking" top-layer @close="closeMemberships">
    <form v-if="session" ref="form" class="mn-dialog mn-membership-dialog" :class="{ 'mn-membership-single': session.mode === 'single' }" role="dialog" aria-modal="true" tabindex="-1"
      :aria-label="heading" @submit.prevent="save" @keydown.stop="keyboard">
      <header><h3>{{ session.mode === 'single' ? `楼层 #${session.floor} 的事件链` : heading }}</h3>
        <button type="button" :disabled="membershipUi.saving" aria-label="关闭事件链关联" @click="closeMemberships">关闭</button></header>
      <div class="mn-dialog-body">
        <template v-if="managing">
          <strong class="mn-chain-name">{{ merging ? '合并到' : '来源链' }} · {{ currentChain?.meta.title }}（{{ currentIds.size }} 条）</strong>
          <div v-if="!confirming" class="mn-operations" role="group" aria-label="成员操作">
            <button v-for="op in actions" :key="op.id" type="button" :disabled="membershipUi.saving"
              :aria-pressed="action === op.id" @click="switchAction(op.id)">{{ op.label }}</button>
          </div>
          <p v-if="merging" class="mn-muted">勾选要并入的链。全部成员去重后并入当前链，来源链随即删除。保留当前链的名称、概要和进展。</p>
          <p v-else-if="unlinking" class="mn-muted">仅解除选中成员与当前链的关联，原摘要和其他链不变。</p>
          <p v-else-if="action === 'copy'" class="mn-muted">把选中摘要关联到另一条链，保留原链中的成员。目标已有的成员会跳过。</p>
          <p v-else class="mn-muted">选中成员移出当前链，{{ action === 'split' ? '另建一条新链' : '移入所选目标链，重复成员只保留一份' }}。其他链不变。</p>
        </template>
        <template v-if="!confirming">
        <template v-if="session.mode !== 'single' && !merging">
          <label>楼层范围<input v-model="range" :disabled="membershipUi.saving" placeholder="全部楼层，或 100-150,180" aria-label="楼层范围" /></label>
          <label>摘要关键词<input v-model="keyword" :disabled="membershipUi.saving" placeholder="按摘要文字或剧情时间筛选" aria-label="摘要关键词" /></label>
          <p v-if="filter.error" class="mn-warning" role="alert">{{ filter.error }}</p>
          <p class="mn-muted">匹配 {{ filter.rows.length }} 条逐楼摘要，已选 {{ selected.size }} 条。翻页和筛选保留选择；无效摘要不能新增关联。</p>
          <div class="mn-actions"><button type="button" :disabled="membershipUi.saving" @click="selectRows(false)">选择本页</button>
            <button type="button" :disabled="membershipUi.saving || !!filter.error" @click="selectRows(true)">选择全部筛选结果</button>
            <button type="button" :disabled="membershipUi.saving || !selected.size" @click="selected = new Set()">清空选择</button></div>
          <div class="mn-membership-rows">
            <label v-for="row in pageRows" :key="row.id" class="mn-member-choice">
              <input type="checkbox" :checked="selected.has(row.id)" :disabled="membershipUi.saving || (!row.valid && !unlinking)" @change="toggleRow(row.id)" />
              <span><strong>#{{ row.floor }}</strong> <small>{{ row.time }}</small><small v-if="!row.valid"> · 待审核或不参与记忆</small><br />{{ row.text.slice(0, 140) }}</span>
            </label>
          </div>
          <div class="mn-actions"><button type="button" :disabled="membershipUi.saving || rowPage === 0" @click="rowPage--">上一页摘要</button>
            <span>{{ rowPage + 1 }} / {{ Math.max(1, Math.ceil(filter.rows.length / pageSize)) }}</span>
            <button type="button" :disabled="membershipUi.saving || (rowPage + 1) * pageSize >= filter.rows.length" @click="rowPage++">下一页摘要</button></div>
          <button v-if="!managing" type="button" :disabled="membershipUi.saving" @click="membershipPicking = true; closeBook()">从聊天摘要卡勾选</button>
          <p v-if="!managing" class="mn-muted">批量操作只向下面的一条链加入，不移除摘要原有的其他关联。</p>
        </template>
        <template v-else-if="session.mode === 'single'">
          <p v-if="!allowed" class="mn-warning">本楼摘要待审核或不参与记忆；可以解除已有关联，新增前请先处理摘要。</p>
          <p class="mn-muted">勾选加入，取消勾选移除。新建链会和本楼关联一起保存；概要可在事件页更新。</p>
        </template>
        <template v-if="showChains">
        <strong v-if="managing">{{ merging ? '选择来源链（可多选）' : '选择目标链' }}</strong>
        <div class="mn-chain-filter">
          <input v-model="chainQuery" :disabled="membershipUi.saving" placeholder="输入链名查找" aria-label="查找事件链" />
          <div class="mn-chain-status" role="group" aria-label="事件链状态">
            <button type="button" :disabled="membershipUi.saving" :aria-pressed="chainStatus === 'unfinished'" @click="chainStatus = 'unfinished'">未完结</button>
            <button type="button" :disabled="membershipUi.saving" :aria-pressed="chainStatus === 'resolved'" @click="chainStatus = 'resolved'">已结束</button>
          </div>
        </div>
        <div class="mn-membership-chains">
          <label v-for="card in pageChains" :key="card.chain.id" class="mn-member-choice">
            <input :type="multiChain ? 'checkbox' : 'radio'" name="event-membership-target"
              :checked="selectedChains.has(card.chain.id)" :disabled="membershipUi.saving || (merging && !card.members.length) || (!allowed && !initialChains.has(card.chain.id))" @change="toggleChain(card.chain.id)" />
            <span>{{ card.meta.title }}<small v-if="managing"> · {{ card.members.length }} 条</small><small v-if="card.chain.archived"> · 已归档</small><small v-if="card.blocked || card.needsReview"> · 待审核</small></span>
          </label>
          <p v-if="!chainRows.length" class="mn-muted">{{ session.cards.length ? '没有匹配的事件链' : '还没有事件链，可以在下面新建' }}</p>
        </div>
        <div v-if="chainRows.length > pageSize" class="mn-actions"><button type="button" :disabled="membershipUi.saving || chainPage === 0" @click="chainPage--">上一页事件链</button>
          <span>{{ chainPage + 1 }} / {{ Math.ceil(chainRows.length / pageSize) }}</span>
          <button type="button" :disabled="membershipUi.saving || (chainPage + 1) * pageSize >= chainRows.length" @click="chainPage++">下一页事件链</button></div>
        </template>
        <button v-if="!managing" type="button" :disabled="membershipUi.saving || !allowed" @click="toggleCreate">{{ creating ? '取消新建事件链' : '新建事件链' }}</button>
        <label v-if="creating || managing && action === 'split'">新事件链名称<input v-model="newTitle" :disabled="membershipUi.saving" maxlength="300" placeholder="填写链名，保存时创建" aria-label="新事件链名称" /></label>
        </template>
        <template v-if="managing">
          <p v-if="action === 'split' && confirming" class="mn-chain-name">新链 · {{ newTitle.trim() }}</p>
          <p v-if="showChains && chosenCards.length" class="mn-chain-name">{{ merging ? '合并后将删除的来源链' : '目标链' }} · {{ chosenCards.map(c => c.meta.title).join('、') }}</p>
          <p v-if="confirming" class="mn-chain-name">所选楼层 · {{ pickedFloors }}</p>
          <p v-if="invalidSelection" class="mn-warning">含待审核或缺失的摘要，不能直接转入其他链。请先核对来源或解除关联。</p>
          <label v-if="confirming && merging" class="mn-member-choice mn-warning">
            <input type="checkbox" :disabled="membershipUi.saving" :checked="deleteConfirmed" @change="deleteConfirmed = !deleteConfirmed" />
            <span>确认删除以上 {{ chosenCards.length }} 条来源链及其旧概要和进展记录，此操作无法撤销。原摘要全部保留。</span>
          </label>
          <p v-if="confirming" class="mn-muted">不改写原摘要，也不会自动生成概要。保存后请核对受影响的概要。</p>
        </template>
        <p role="status">已选 {{ picked.size }} 条摘要 · 新增 {{ counts.added }} 条关联 · 已在链中 {{ counts.already }} 条<span v-if="session.mode === 'single' || managing"> · 移除 {{ counts.removed }} 条关联</span></p>
        <p v-if="membershipUi.error" class="mn-warning" role="alert">{{ membershipUi.error }}</p>
      </div>
      <footer>
        <button v-if="confirming" type="button" :disabled="membershipUi.saving" @click="confirming = false">返回调整</button>
        <button v-else type="button" :disabled="membershipUi.saving" @click="closeMemberships">取消</button>
        <button class="mn-primary" :disabled="!canSave">{{ membershipUi.saving ? '保存中…' : managing ? (confirming && merging ? '确认合并并删除来源链' : (confirming ? '确认' : '核对') + actionLabel) : session.mode === 'single' ? '保存关联' : '确认加入' }}</button>
      </footer>
    </form>
  </ModalMask>
  <aside v-if="session && membershipPicking" class="mn-membership-picking" aria-label="事件链多选" role="region">
    <span>在聊天摘要卡勾选 · 已选 {{ selected.size }} 条</span>
    <button type="button" @click="membershipPicking = false">选择目标链</button>
    <button type="button" @click="closeMemberships">取消</button>
  </aside>
</template>
<style scoped>
.mn-membership-picking { position: fixed; bottom: max(12px, env(safe-area-inset-bottom)); left: 12px; right: 12px; z-index: 10001; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 12px; border: 1px solid var(--bbs-line); border-radius: 10px; background: var(--bbs-bg, #222); color: var(--bbs-ink); box-shadow: 0 4px 18px #0004; }
.mn-membership-dialog { width: min(600px, calc(100vw - 24px)); max-height: min(92vh, 900px); max-height: min(92dvh, 900px); }
.mn-membership-single { height: min(760px, 92vh); height: min(760px, 92dvh); }
.mn-membership-dialog header { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-shrink: 0; }
.mn-membership-dialog header h3 { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.mn-membership-dialog header button { flex-shrink: 0; }
.mn-membership-dialog .mn-dialog-body { display: flex; flex: 1 1 auto; flex-direction: column; gap: 12px; padding-top: 12px; }
.mn-membership-dialog .mn-dialog-body > * { flex-shrink: 0; }
.mn-membership-dialog label { display: flex; flex-direction: column; gap: 6px; margin: 0; }
.mn-membership-dialog input:not([type=checkbox]):not([type=radio]) { width: 100%; min-width: 0; box-sizing: border-box; }
.mn-chain-filter { display: flex; flex-direction: column; gap: 10px; }
.mn-membership-dialog .mn-chain-filter input { min-height: 36px; padding: 7px 10px; border-radius: 8px; }
.mn-chain-status { display: flex; gap: 4px; padding: 3px; border: 1px solid var(--bbs-line); border-radius: 10px; }
.mn-chain-status button { flex: 1; min-width: 0; min-height: 34px; padding: 6px 10px; border: 0; border-radius: 7px; background: transparent; color: var(--bbs-ink); }
.mn-chain-status button[aria-pressed="true"] { background: var(--bbs-accent); color: var(--bbs-on-accent, #fff); }
.mn-membership-dialog .mn-dialog-body > .mn-muted { margin: 0; }
.mn-membership-dialog .mn-member-choice { flex-direction: row; align-items: flex-start; gap: 9px; margin: 0; padding: 8px 0; border-bottom: 1px solid var(--bbs-line); }
.mn-membership-dialog .mn-member-choice input { flex: 0 0 16px; width: 16px; height: 16px; padding: 0; margin: 4px 0 0; accent-color: var(--bbs-accent); }
.mn-member-choice span { min-width: 0; overflow-wrap: anywhere; }
.mn-member-choice small { opacity: .7; }
.mn-membership-rows, .mn-membership-chains { max-height: 240px; overflow-y: auto; }
.mn-membership-single .mn-membership-chains { flex: 1 0 180px; max-height: 420px; overscroll-behavior: contain; }
.mn-membership-dialog .mn-actions { margin: 0; }
.mn-membership-dialog footer { flex-wrap: wrap; }
.mn-operations { display: flex; flex-wrap: wrap; gap: 6px; }
.mn-operations button { flex: 1 0 auto; min-height: 34px; padding: 5px 9px; }
.mn-operations button[aria-pressed="true"] { background: var(--bbs-accent); color: var(--bbs-on-accent, #fff); }
.mn-chain-name { margin: 0; overflow-wrap: anywhere; }
</style>
