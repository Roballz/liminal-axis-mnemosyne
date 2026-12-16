import { shallowRef } from 'vue';
import { getContext, type STContext } from '@/st/context';
import { toast } from '@/st/toast';
import { PLUGIN_VERSION } from '@/version';
import type { HistoryStats } from './inject';

const key = 'mnemosyne.generation-pauses.v1';
const limit = 24;
export interface GenerationTrace {
  type: string;
  floors: number;
  archive: string;
  prefixIssue?: string;
  recall: string;
  recallReason?: string;
  before?: HistoryStats;
  after?: HistoryStats;
  stage: string;
  slot?: string;
  promptMessages?: number;
  stopped?: boolean;
}
type Entry = GenerationTrace & { time: number; version: string; reason: string };
function read(): Entry[] {
  try {
    const data = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(data)) return data.filter(e => e && typeof e.reason === 'string' && Number.isFinite(e.time)).slice(0, limit);
  } catch { /* Storage may be disabled. Keep the current session usable. */ }
  return [];
}
export const generationPauses = shallowRef<Entry[]>(read());
function save(entries: Entry[]) {
  generationPauses.value = entries;
  try { localStorage.setItem(key, JSON.stringify(entries)); } catch { /* In-memory export still works. */ }
}
export function clearGenerationPauses() { save([]); }
export function exportGenerationPauses() {
  const blob = new Blob([JSON.stringify({ schema: 1, pauses: generationPauses.value }, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `mnemosyne-generation-${Date.now()}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// Only controlled labels and counts. Never include error strings, requests, chat IDs or model output.
export function recordPause(trace: GenerationTrace, reason: string) {
  save([{ ...trace, reason, time: Date.now(), version: PLUGIN_VERSION }, ...generationPauses.value.slice(0, limit - 1)]);
  toast(`${trace.stopped === false ? '正文停止失败' : '正文生成已暂停'}：${reason}。详见档案页「生成诊断」。`, 'warning', true);
}

// TT emits GENERATE_AFTER_DATA for Generate, after context trimming and before
// transport. generateRaw and the individual model clients do not own this hook.
let pending: { chat: STContext['chat']; id?: string; trace: GenerationTrace; history: string } | undefined;
export function armPromptCheck(ctx: STContext, trace: GenerationTrace, history: string) {
  if (!ctx.eventTypes?.GENERATE_AFTER_DATA || !ctx.stopGeneration || !history) return;
  pending = { chat: ctx.chat, id: ctx.getCurrentChatId?.(), trace, history };
}

function hasHistory(prompt: unknown, history: string): boolean {
  // Inspect strings in place, including multimodal content. No stringify or
  // flattened copy of the full prompt. TT may substitute macros / trim spaces.
  const marker = '[历史剧情摘要]';
  const body = history.slice(history.indexOf(marker) + marker.length, history.lastIndexOf('〔私密简报结束〕')).trim();
  const matches = (value: unknown) => {
    if (typeof value !== 'string') return false;
    const start = value.indexOf(marker);
    if (start < 0) return false;
    const end = value.indexOf('〔私密简报结束〕', start + marker.length);
    if (end < 0 || !body) return false;
    const actual = value.slice(start + marker.length, end).trim();
    if (actual === body) return true;
    // Compare literal parts in order even when TT expanded {{user}} etc.
    const compact = actual.replace(/\s+/g, '');
    let offset = 0;
    for (const part of body.replace(/\s+/g, '').split(/\{\{[^{}]*\}\}/)) {
      if (!part) continue;
      const index = compact.indexOf(part, offset);
      if (index < 0) return false;
      offset = index + part.length;
    }
    return !!compact;
  };
  if (!Array.isArray(prompt)) return matches(prompt);
  return prompt.some(message => {
    const content = message?.content ?? message;
    return Array.isArray(content) ? content.some(part => matches(part?.text)) : matches(content);
  });
}
export function bindPromptCheck(ctx: STContext) {
  const { eventTypes: types, eventSource: events } = ctx;
  if (!types.GENERATE_AFTER_DATA || !ctx.stopGeneration) return;
  const clear = () => { pending = undefined; };
  for (const event of [types.GENERATION_ENDED, types.GENERATION_STOPPED, types.CHAT_CHANGED])
    if (event) events.on(event, clear);
  events.on(types.GENERATION_STARTED, (_type, _options, dryRun) => { if (!dryRun) clear(); });
  const inspect = (data: any, dryRun?: boolean) => {
    if (!pending || dryRun) return;
    const { chat, id, trace, history } = pending;
    clear();
    const live = getContext();
    if (!live || live.chat !== chat || live.getCurrentChatId?.() !== id) return;
    const prompt = data?.prompt ?? data?.messages ?? data?.input;
    if (hasHistory(prompt, history)) return;
    trace.stage = '请求组装后';
    trace.promptMessages = Array.isArray(prompt) ? prompt.length : undefined;
    trace.slot = live.extensionPrompts ? (live.extensionPrompts.mnemosyne_memory_history?.value === history
      ? '仍在' : '组装中被清空或替换') : '不可读';
    try { trace.stopped = !!live.stopGeneration && live.stopGeneration() !== false; }
    catch { trace.stopped = false; }
    recordPause(trace, trace.slot === '仍在' ? '前情已写入，但 TT 组装的正文请求缺少完整前情' : 'TT 组装正文时前情丢失');
  };
  if (events.makeLast) events.makeLast(types.GENERATE_AFTER_DATA, inspect);
  else events.on(types.GENERATE_AFTER_DATA, inspect);
}
