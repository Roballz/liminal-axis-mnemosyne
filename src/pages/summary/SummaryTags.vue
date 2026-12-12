<script setup lang="ts">
import FloorEventAction from "@/components/FloorEventAction.vue";
import { computed, inject, ref, shallowRef } from 'vue';
import { SUMMARY_CTX } from './ctx';
import ModalMask from '@/components/ModalMask.vue';
import { getContext } from '@/st/context';
import { toast } from '@/st/toast';
import { afterDialogClose } from '@/st/dialog-paint';
import { getLeaf, editLeafTags } from '@/memory/apply';
import { derivedMeta } from '@/memory/store';
import { normalizeTags, splitTerms, type EventHint, type SummaryTags } from '@/memory/contextTags';
import { dailyInstalled, dailyState, hostVersion, syncDaily, readDailyEventEditor, dailyCurrent, refreshDailyTables } from '@/mnemosyne/bridge';
import { refreshInjection } from '@/memory/inject';
import { saveMemberships } from '@/mnemosyne/event-memberships';
import { activeLibrary } from '@/mnemosyne/db';

const props = defineProps<{ floor: number; leafId: string }>();
const tags = computed(() => {
  void derivedMeta.rev;
  const leaf = getLeaf(getContext()?.chat?.[props.floor]);
  return leaf?.id === props.leafId ? normalizeTags(leaf.tags) : undefined;
});
// One validated directory per page revision, never one full chat serialization per card.
const pageEvents = inject(SUMMARY_CTX)!.events;
const events = shallowRef<EventHint[]>([]);
let editor: Awaited<ReturnType<typeof readDailyEventEditor>> | null = null;
let memoryId = '';
const opened = ref(false), busy = ref(false), publicOnly = ref(false);
const eventSearch = ref(''), eventPageSize = ref(80);
const filteredEvents = computed(() => {
  if (!opened.value) return [];
  const q = eventSearch.value.trim().toLocaleLowerCase();
  return q ? events.value.filter(e => e.title.toLocaleLowerCase().includes(q) || e.id.toLocaleLowerCase().includes(q)) : events.value;
});
const displayedEvents = computed(() => filteredEvents.value.slice(0, eventPageSize.value));
const participants = ref(''), reason = ref(''), eventIds = ref<string[]>([]);
const mentioned = ref(''), concepts = ref(''), hooks = ref('');
let initialEventIds = new Set<string>();
let expectedHost = '';
async function open(publication = false) {
  busy.value = true;
  const chat = getContext()?.chat;
  try {
    editor = dailyInstalled() && !publication ? await readDailyEventEditor() : null;
    const source = editor?.view.memories.find(m => m.level === 0 && m.hostId === props.leafId && editor!.view.refs[props.floor]?.message === m.anchor);
    if (editor && !source) throw new Error('本楼缺少匹配的归档摘要，请在本楼或档案页「待重新归档」中核对摘要。');
    memoryId = source?.id ?? '';
    events.value = editor ? editor.projection.cards.map(c => ({ id: c.chain.id, title: c.meta.title,
      status: c.meta.status, archived: !!c.chain.archived, needsReview: !!c.needsReview || !!c.blocked })) : pageEvents.value;
    if (getContext()?.chat !== chat || getLeaf(chat?.[props.floor])?.id !== props.leafId) throw new Error('摘要已改变，请重新打开');
    expectedHost = hostVersion();
    publicOnly.value = publication;
    participants.value = tags.value?.participants?.join('、') ?? '';
    mentioned.value = tags.value?.mentioned?.join('、') ?? '';
    concepts.value = tags.value?.concepts?.join('、') ?? '';
    hooks.value = tags.value?.hooks?.join('、') ?? '';
    reason.value = tags.value?.public?.reason ?? '';
    eventIds.value = editor ? editor.projection.cards.filter(c => c.members.some(m => m.memory === memoryId)).map(c => c.chain.id) : [...(tags.value?.eventIds ?? [])];
    initialEventIds = new Set(eventIds.value);
    eventSearch.value = '';
    eventPageSize.value = 80;
    opened.value = true;
  } catch (error) { toast((error as Error).message, 'warning'); }
  finally { busy.value = false; }
}
async function persist(value: SummaryTags) {
  if (!editLeafTags(props.floor, props.leafId, value)) throw new Error('摘要已改变，请重新打开');
  refreshInjection();
  if (dailyInstalled()) await syncDaily();
}
async function togglePublic() {
  if (!tags.value?.public) return open(true);
  busy.value = true;
  try { const next = { ...tags.value }; delete next.public; await persist(next); }
  catch (error) { toast((error as Error).message, 'warning'); }
  finally { busy.value = false; }
}
async function save() {
  if (busy.value || !opened.value) return;
  if (publicOnly.value && !reason.value.trim()) return;
  const membershipChanged = initialEventIds.size !== eventIds.value.length || eventIds.value.some(id => !initialEventIds.has(id));
  const next: SummaryTags = publicOnly.value
    ? { ...(tags.value ?? { version: 1, planIds: [], eventIds: [] }), public: { reason: reason.value.trim() } }
    : { version: 1, ...(participants.value.trim() || tags.value?.participants ? { participants: participants.value.split(/[、,，\n]/).map(s => s.trim()).filter(Boolean) } : {}),
      ...(mentioned.value || tags.value?.mentioned ? { mentioned: splitTerms(mentioned.value) } : {}),
      ...(concepts.value || tags.value?.concepts ? { concepts: splitTerms(concepts.value) } : {}),
      ...(hooks.value || tags.value?.hooks ? { hooks: splitTerms(hooks.value) } : {}),
      planIds: tags.value?.planIds ?? [], eventIds: membershipChanged ? eventIds.value : tags.value?.eventIds ?? [], ...(tags.value?.public ? { public: tags.value.public } : {}) };
  busy.value = true;
  const chat = getContext()?.chat, leafId = props.leafId, floor = props.floor;
  opened.value = false;
  let membershipSaved = false;
  try {
    await afterDialogClose();
    if (chat !== getContext()?.chat || leafId !== props.leafId || props.floor !== floor || expectedHost !== hostVersion())
      throw new Error('聊天或摘要已改变，请重新打开编辑窗口');
    if (editor && !publicOnly.value) {
      const session = editor;
      if (session.lib !== await activeLibrary() || !await dailyCurrent(session.view, session.host, session.generation)) throw new Error('事件已改变，请重新打开');
      if (membershipChanged) {
        await saveMemberships(session.lib, session.view, { mode: 'replace', memories: [memoryId], eventIds: eventIds.value },
        () => expectedHost === hostVersion() && session.generation === dailyState.generation);
        membershipSaved = true;
        await refreshDailyTables();
      }
    }
    if (chat !== getContext()?.chat || leafId !== props.leafId || props.floor !== floor || expectedHost !== hostVersion())
      throw new Error('摘要已改变，请重新打开');
    if (JSON.stringify(normalizeTags(next)) !== JSON.stringify(tags.value)) await persist(next);
    opened.value = false;
  }
  catch (error) {
    if (!membershipSaved && chat === getContext()?.chat && expectedHost === hostVersion() && props.leafId === leafId) opened.value = true;
    toast(`${membershipSaved ? '事件关联已保存；标签未完成：' : ''}${(error as Error).message}`, 'warning', true);
  }
  finally { busy.value = false; }
}
</script>

<template>
  <div class="bbs-tags-top">
    <button class="bbs-tag-names" type="button" title="编辑人物、召回标签和事件" :disabled="busy" @click.stop="open()">
      <span v-for="name in tags?.participants" :key="name">{{ name }}</span>
      <span v-if="!tags?.participants?.length" class="bbs-tag-empty">{{ tags?.participants ? '未标记人物' : '添加人物' }}</span>
    </button>
    <button class="bbs-tag-public" type="button" :class="{ 'is-on': tags?.public }" :aria-pressed="!!tags?.public" :title="tags?.public?.reason || '标为公开并填写原因'" :disabled="busy" @click.stop="togglePublic">公开</button>
  </div>
  <FloorEventAction :floor="floor" :leaf-id="leafId" compact />
  <ModalMask v-if="opened" open @close="opened = false">
    <div class="bbs-modal bbs-tags-modal" role="dialog" aria-modal="true" :aria-label="publicOnly ? '公开理由' : '编辑摘要标签'" @click.stop>
      <header class="bbs-modal-head"><strong>{{ publicOnly ? '公开理由' : '摘要标签' }}</strong><button class="bbs-btn" @click="opened = false">关闭</button></header>
      <template v-if="publicOnly">
        <p>说明在场人物之外的人可能如何得知这些事。</p>
        <textarea v-model="reason" class="bbs-input" rows="3" maxlength="200" placeholder="例如：被意外直播泄露" />
      </template>
      <template v-else>
        <label>在场人物<input v-model="participants" class="bbs-input" placeholder="名字之间用顿号分隔" /></label>
        <label>提及人物<input v-model="mentioned" class="bbs-input" placeholder="被谈及但未在场的人，用顿号分隔" /></label>
        <label>概念／关键词<input v-model="concepts" class="bbs-input" placeholder="如：紧急联系人、住院告知书" /></label>
        <label>伏笔线索<input v-model="hooks" class="bbs-input" placeholder="如：录屏缺失的十秒" /></label>
        <fieldset v-if="events.length"><legend>相关事件（完整目录 · {{ events.length }} 条）</legend>
          <input v-model="eventSearch" class="bbs-input" placeholder="搜索事件名称或 ID" @input="eventPageSize = 80" />
          <label v-for="e in displayedEvents" :key="e.id"><input v-model="eventIds" type="checkbox" :value="e.id" />{{ e.title }}<small v-if="e.archived">已归档</small><small v-if="e.needsReview">待审核</small></label>
          <button v-if="displayedEvents.length < filteredEvents.length" type="button" class="bbs-btn" @click="eventPageSize += 80">显示更多（{{ displayedEvents.length }}/{{ filteredEvents.length }}）</button>
          <small>勾选即加入事件链，取消即移出；事件链中的关联也会显示在这里。</small>
        </fieldset>
      </template>
      <footer class="bbs-modal-foot"><button class="bbs-btn" @click="opened = false">取消</button><button class="bbs-btn bbs-btn-primary" :disabled="busy || (publicOnly && !reason.trim())" @click="save">保存</button></footer>
    </div>
  </ModalMask>
</template>

<style scoped>
.bbs-tags-top { display:flex; align-items:center; gap:10px; padding:7px 0; margin-bottom:6px; border-bottom:1px solid var(--bbs-line); }
.bbs-tag-names { display:flex; flex-wrap:wrap; gap:5px; flex:1; text-align:left; border:0; background:none; padding:0; color:inherit; cursor:pointer; }
.bbs-tag-names span { font-size:11px; padding:2px 7px; border-radius:4px; background:color-mix(in srgb, var(--bbs-accent, #b89b60) 14%, transparent); }
.bbs-tag-empty { opacity:.65; }
.bbs-tag-public { border:1px solid var(--bbs-line); background:none; color:inherit; opacity:.65; border-radius:12px; padding:3px 9px; font-size:11px; cursor:pointer; }
.bbs-tag-public.is-on { opacity:1; color:var(--bbs-accent, #b89b60); border-color:currentColor; }
.bbs-tags-modal { display:flex; flex-direction:column; gap:14px; }
.bbs-tags-modal fieldset { max-height:180px; overflow:auto; border:1px solid var(--bbs-line); border-radius:6px; }
.bbs-tags-modal label { display:flex; align-items:center; flex-wrap:wrap; gap:8px; padding:5px; }
.bbs-tags-modal label > .bbs-input { width:100%; }
</style>
