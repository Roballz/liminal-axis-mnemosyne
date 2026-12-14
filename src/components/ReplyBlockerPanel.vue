<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { previewBlockedReply, readReplyBlockers, locateReplyBlocker, replyDiagnosticEpoch } from '@/mnemosyne/bridge';
import { reviewableReply, replyBlockerText, type ReplyBlocker, type ReplyBlockerPage } from '@/mnemosyne/reply-finality';
import { closeBook } from '@/state/ui';
import { toast } from '@/st/toast';
const props = defineProps<{ initial: ReplyBlocker; disabled?: boolean; allowReview?: boolean }>();
const emit = defineEmits<{ located: []; recover: [save: () => Promise<void>] }>();
const page = shallowRef<ReplyBlockerPage | null>(null), seed = shallowRef<ReplyBlocker | null>(null);
const busy = ref(false), error = ref('');
const review = shallowRef<ReturnType<typeof previewBlockedReply> | null>(null);
function preview() {
    if (!props.allowReview || !seed.value || busy.value || props.disabled) return;
    try { error.value = ''; review.value = previewBlockedReply(seed.value); }
    catch (e) { error.value = (e as Error).message; }
}
function recover(event: Event) {
    const pending = review.value, run = ticket;
    if (!event.isTrusted || !pending || !props.allowReview || busy.value || props.disabled) return;
    emit('recover', () => pending.confirm(() => run === ticket && review.value === pending));
}
let ticket = 0;
watch(() => [props.initial, replyDiagnosticEpoch.value], () => {
    ticket++; page.value = null; review.value = null;
    seed.value = props.initial.current() ? props.initial : null;
    error.value = seed.value ? '' : '聊天或正文已变化，请重新检查';
}, { immediate: true, flush: 'sync' });
onBeforeUnmount(() => { ticket++; });
// At most one known blocker plus one bounded page; never accumulate a huge DOM list.
const rows = computed(() => [...(seed.value ? [seed.value] : []),
    ...(page.value?.items ?? []).filter(item => item.floor !== seed.value?.floor)]);
async function inspect(restart = false) {
    if (busy.value || props.disabled) return;
    const run = ++ticket; busy.value = true; error.value = '';
    try {
        const result = await readReplyBlockers(restart ? undefined : page.value?.next);
        if (run === ticket && result.current()) page.value = result;
    } catch (e) { if (run === ticket) { page.value = null; seed.value = null; error.value = (e as Error).message; } }
    finally { busy.value = false; }
}
async function locate(item: ReplyBlocker) {
    if (busy.value || props.disabled) return;
    const run = ++ticket; busy.value = true; error.value = '';
    try {
        const result = await locateReplyBlocker(item);
        if (run !== ticket) return;
        if (result === 'unsupported') error.value = `当前宿主无法自动定位，请在聊天中查找楼层 #${item.floor}（编号从 0 开始），核对后用原生勾号保存。`;
        else {
            toast(`已请求定位楼层 #${item.floor}；若未跳转，请按该楼号查找。核对正文后用原生勾号保存。`, 'info');
            emit('located'); closeBook();
        }
    } catch (e) { if (run === ticket) error.value = (e as Error).message; }
    finally { busy.value = false; }
}
</script>
<template>
  <section class="mn-reply-blockers" aria-label="需先确认的正文">
    <strong>需先确认的正文</strong>
    <p>旧楼层也可能阻挡归档。需要修改时，请定位到原文编辑保存。</p>
    <ul>
      <li v-for="item in rows" :key="`${item.floor}:${item.swipe}`">
        <span>楼层 #{{ item.floor }} · swipe {{ item.swipe + 1 }}：{{ replyBlockerText[item.reason] }}</span>
        <button :disabled="busy || disabled" @click="locate(item)">定位原文</button>
        <button v-if="allowReview && item === seed && reviewableReply(item) && !review" :disabled="busy || disabled" @click="preview">核对当前正文</button>
        <div v-if="item === seed && review" class="mn-reply-review">
          <p>请核对 #{{ review.floor }} · swipe {{ review.swipe + 1 }} 的完整正文，确认没有截断或错误信息。</p>
          <pre tabindex="0">{{ review.text }}</pre>
          <p>只确认这一版正文，其他楼层和摘要仍需单独核对。</p>
          <button :disabled="busy || disabled" @click="recover">确认正文并重试归档</button>
          <button :disabled="busy || disabled" @click="review = null">取消</button>
        </div>
      </li>
    </ul>
    <p v-if="page" role="status">已检查 {{ page.examined }} / {{ page.total }} 楼；{{ page.next ? '仅部分结果，尚未检查完' : '本轮检查结束' }}。本页显示 {{ page.items.length }} 处；上方保留首次发现项。</p>
    <p v-else>此处先显示归档发现的一处；可能还有其他未确认楼层。楼号从 0 开始。</p>
    <p>各页为检查时的快照；归档仍会复核全部正文。</p>
    <div v-if="!review" class="mn-reply-actions">
      <button v-if="!page || page.next" :disabled="busy || disabled" @click="inspect()">{{ busy ? '检查中…' : page ? '继续检查' : '检查其他楼层' }}</button>
      <button :disabled="busy || disabled" @click="inspect(true)">重新检查</button>
    </div>
    <p v-if="error" class="mn-warning" role="alert">{{ error }}</p>
  </section>
</template>
<style scoped>
.mn-reply-blockers { margin: 12px 0; padding: 12px; border: 1px solid var(--bbs-line); border-radius: 8px; font-size: 13px; }
.mn-reply-blockers p { line-height: 1.5; }
.mn-reply-blockers ul { padding-left: 20px; }
.mn-reply-blockers li { margin: 8px 0; overflow-wrap: anywhere; }
.mn-reply-blockers button { margin: 4px; min-height: 36px; color: inherit; background: var(--bbs-surface-2); border: 1px solid var(--bbs-line); border-radius: 6px; cursor: pointer; }
.mn-reply-review pre { max-height: 36vh; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; padding: 10px; font: inherit; color: inherit; background: var(--bbs-surface-2); }
.mn-reply-actions { display: flex; flex-wrap: wrap; }
</style>
