import { currentEventHints } from '@/mnemosyne/bridge';
import { textList, type EventHint, type RecallContext } from '../contextTags';
/**
 * 向量召回的查询重写(Query Rewrite)。
 *
 * 复刻 Horae 的「小模型把当前剧情重写成 INTENT + 多条检索 Q」思路与提示词(用户已优化版),
 * 但**上下文构造是柏宝书自己的**(见 .carryover-plan.md「查询重写上下文构造」):
 *  结构 = [历史剧情摘要] + 最近窗口全文 + [状态快照] + [用户输入]
 *  - 状态一律走 deriveMemory(不假设 getLatestState 干净);
 *  - 状态快照精确放置:从窗口起点扫到第一个「无有效叶子」的楼停下,
 *    快照 = deriveMemory(chat, 洞楼index),插在「连续叶子前缀末尾」之后、洞楼之前;
 *  - 快照只含**滚出窗口的主角档案/items/plans**(时间/地点/在场已在全文里,不重复)。
 *
 * 产出多条 query,各自 embed → vec/search 按最高余弦融合；可选 BM25 在召回层做 RRF。
 * INTENT 兼作 rerank 的 query。任何失败都抛错，召回侧清空本轮注入，不降级改写。
 */

import type { STContext, STMessage } from '@/st/context';
import { getContext } from '@/st/context';
import { apiSettings, resolveVectorModel } from '@/api/settings';
import { deriveMemory, getLeaf, leafValid } from '../apply';
import { resolveKeepStart } from '../engine';
import { renderHistoryNodes, selectHistoryNodesBefore } from '../inject';
import { fmtItems, fmtNpcs, fmtPlans, fmtProtagonist, JAILBREAK_PROMPT, QUERY_REWRITE_SYSTEM, QUERY_REWRITE_TAIL } from '../prompts';
import { memory } from '../store';
import { cleanBody } from '../timeTag';
import { fetchWithTimeoutRetry } from './embed';

/** rewrite 模型最多取几条 query(对齐 Horae) */
const MAX_QUERIES = 6;
/** 场景意图用于精排,允许比检索短句更完整的上下文。 */
const MAX_INTENT_LEN = 360;
/** 单条 query 限长 */
const MAX_QUERY_LEN = 220;

export interface RewriteResult {
  context?: RecallContext;
  /** 检索对象的主名。未返回或格式错误时保留 undefined，明确无人时为 []。 */
  queryPeople?: string[];
  focusQueryIndex?: number;
  /** 场景意图描述(兼作 rerank 的 query) */
  intent: string;
  /** 多条检索 query(已去重限长) */
  queries: string[];
}

interface ChatMsg {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** 把楼层正文清洗成可读文本,与喂摘要模型同口径(cleanBody:裁正文段 + 整块删噪声标签 + 时间转文本)。 */
function cleanFloor(m: STMessage): string {
  return cleanBody(m.mes);
}

/**
 * 构造状态快照文本(只含滚出窗口、长期有效的 items/plans)。
 * upTo = 第一个无叶子楼的索引(快照截到它之前)。无有意义内容返回空串。
 */
function buildStateSnapshot(st: ReturnType<typeof deriveMemory>, protagonistName: string): string {
  const lines: string[] = [];
  if (Object.values(st.protagonist).some(Boolean)) {
    const name = st.protagonist.aliases?.length && protagonistName ? `（主名：${protagonistName}）` : '';
    lines.push(`主角当前档案${name}:\n${fmtProtagonist(st.protagonist)}`);
  }
  if (st.items.length) {
    lines.push(`物品清单:\n${fmtItems(st.items.map(i => ({ name: i.name, qty: i.qty, desc: i.desc, carried: i.carried, location: i.location })))}`);
  }
  if (st.npcs.length) {
    lines.push(`NPC名册:\n${fmtNpcs(st.npcs.map(n => ({ name: n.name, aliases: n.aliases, gender: n.gender, title: n.title, follow: n.follow, location: n.location })))}`);
  }
  const openPlans = st.plans.filter(p => p.status === 'open');
  if (openPlans.length) {
    lines.push(`未了结的计划/悬念:\n${fmtPlans(openPlans)}`);
  }
  if (!lines.length) return '';
  return `[状态快照:以下为已滚出最近窗口、但仍有效的主角档案、物品、NPC 与未了结计划,供你解析模糊指代]\n${lines.join('\n')}`;
}

/**
 * 找状态快照的插入点:从窗口起点向后扫,返回第一个「无有效叶子」楼的索引。
 * 全部有叶子则返回 chat.length(快照截到全部窗口,放最末)。
 */
function findSnapshotCut(chat: STMessage[], windowStart: number): number {
  for (let i = windowStart; i < chat.length; i++) {
    if (chat[i]?.extra?.bbs_omit) continue;
    if (!leafValid(chat[i])) return i;
  }
  return chat.length;
}

/**
 * 构造发给 rewrite 模型的消息序列。
 *
 * ⚠️ 许多向量渠道要求 system 消息**仅允许出现在数组最开头**,中间不得再有 system。
 * 故对齐 Horae 的形态:**开头唯一一条 system + 中间纯 user/assistant 对话 + 结尾一条 user**。
 *  - 历史剧情摘要并入开头那条 system(属背景设定,合法地待在开头);
 *  - 状态快照不独立成 system,而是**拼进对话消息正文**(放在 cut 点前一条之后、洞楼之前),
 *    保持中间无 system,从而兼容「system 只能在开头」的渠道。
 */
function buildMessages(chat: STMessage[], ctx: STContext, request: ContextRequest): { messages: ChatMsg[]; eventIds: Set<string> } {
  const windowStart = resolveKeepStart(chat);
  const cut = findSnapshotCut(chat, windowStart);
  // Synchronous, request-local reuse. A full-chat catalog and an earlier cutoff
  // must never share state; matching cutoffs may use the same exact replay.
  const states = new Map<number, ReturnType<typeof deriveMemory>>();
  const stateAt = (end: number) => {
    let state = states.get(end);
    if (!state) { state = deriveMemory(chat, end); states.set(end, state); }
    return state;
  };

  // 开头唯一 system:系统提示词 +(可选)历史剧情摘要,合并为一条,保证 system 只出现在开头
  const history = renderHistoryNodes(selectHistoryNodesBefore(memory.summaries, chat, windowStart));
  let systemContent = history ? `${QUERY_REWRITE_SYSTEM}\n\n[历史剧情摘要]\n${history}` : QUERY_REWRITE_SYSTEM;
  // 启用破限:把破限提示词置顶拼进开头这条唯一 system 的最前面。
  // 不新增一条 system,以守住「system 仅允许出现在数组最开头」的渠道约束——拼进即等于「最开头 + system 身份」。
  // 破限文本取自「自定义提示词 · 破限」,留空则回退内置默认(与摘要/总结两端同口径,见 engine.ts)。
  if (apiSettings.vector.queryRewriteJailbreak) {
    const jb = apiSettings.prompts.jailbreak.trim() || JAILBREAK_PROMPT;
    if (jb) systemContent = `${jb}\n\n${systemContent}`;
  }
  const protocol = contextProtocol(request);
  if (protocol) {
    const catalog = {
      participants: request.people ? contextParticipants(chat, stateAt(chat.length), ctx) : undefined,
      events: request.events,
    };
    systemContent += `\n${protocol}\n可引用事项目录：${JSON.stringify(catalog)}`;
  }
  const messages: ChatMsg[] = [{ role: 'system', content: systemContent }];

  // 平铺窗口对话(纯 user/assistant),记录原 msgIndex 以定位快照插入点
  const convo: Array<{ role: 'user' | 'assistant'; content: string; index: number }> = [];
  for (let i = windowStart; i < chat.length; i++) {
    const m = chat[i];
    if (!m) continue;
    if (m.extra?.bbs_omit) continue;
    if (m.is_system && m.extra?.type) continue; // 原生系统楼跳过
    const text = cleanFloor(m);
    if (!text) continue;
    convo.push({ role: m.is_user ? 'user' : 'assistant', content: text, index: i });
  }

  // 状态快照:拼进对话消息正文(不独立成 system)。语义 = 截止 cut(第一个无叶子楼)之前的确凿状态。
  const snapshot = buildStateSnapshot(stateAt(cut), ctx.name1);
  if (snapshot) {
    if (!convo.length) {
      // 窗口无可用对话消息 → 兜底放一条 user 承载(仍非 system)
      messages.push({ role: 'user', content: snapshot });
    } else {
      const cutPos = convo.findIndex(c => c.index >= cut);
      if (cutPos === -1) {
        // cut 在所有对话之后(窗口全有叶子)→ 拼进最后一条末尾
        const last = convo[convo.length - 1];
        last.content = `${last.content}\n\n${snapshot}`;
      } else if (cutPos === 0) {
        // cut 点即首条对话(之前无对话可承载)→ 拼进它的前缀
        convo[0].content = `${snapshot}\n\n${convo[0].content}`;
      } else {
        // 拼进 cut 点前一条对话的末尾(连续叶子前缀末尾之后、洞楼之前)
        const prev = convo[cutPos - 1];
        prev.content = `${prev.content}\n\n${snapshot}`;
      }
    }
  }

  for (const c of convo) messages.push({ role: c.role, content: c.content });

  // 收尾提示词
  messages.push({ role: 'user', content: QUERY_REWRITE_TAIL + (protocol ? `\n${protocol}` : '') });
  return { messages, eventIds: new Set(request.events?.map(event => event.id) ?? []) };
}

/** 保持原 Query 路径语义:只移除端点后缀,由宿主追加 /chat/completions,不自动补 /v1。 */
function chatCompletionsBase(rawUrl: string): string {
  return String(rawUrl || '')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/embeddings$/i, '')
    .replace(/\/chat\/completions$/i, '');
}

/** 独立解析 INTENT、Q、PEOPLE 和可选 CONTEXT。辅助名单无效时仍保留有效的 Q。 */
export function parseResponse(text: string): RewriteResult {
  const lines = String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\\n/g, '\n')
    // 双保险:即便请求关了 enable_thinking,个别模型仍会吐 <think> 块,先整段剥掉再逐行解析,
    // 否则思维链里出现的 INTENT/Q 字样会污染解析结果。
    .replace(/<think(?:ing)?\b[\s\S]*?<\/think(?:ing)?>/gi, '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  let intent = '';
  let context: RecallContext | undefined;
  let queryPeople: string[] | undefined;
  const queries: string[] = [];
  const seen = new Set<string>();
  const marked = new Set<string>();

  for (const raw of lines) {
    // 去掉行首的 -/*/•、数字编号
    const line = raw.replace(/^\s*(?:[-*•]\s*)?(?:\d+[.)、]\s*)?/, '').trim();
    const pm = line.match(/^PEOPLE\s*[:：]\s*(.+)$/i);
    if (pm) {
      try {
        const value = JSON.parse(pm[1]);
        if (Array.isArray(value) && value.every(name => typeof name === 'string')) queryPeople = textList(value);
      } catch { /* 不从普通文本猜测单字姓名。 */ }
      continue;
    }
    const cm = line.match(/^CONTEXT\s*[:：]\s*(.+)$/i);
    if (cm) {
      try {
        const value = JSON.parse(cm[1]);
        if (value && typeof value === 'object') context = { participants: textList(value.participants), planIds: [], eventIds: textList(value.eventIds) };
      } catch { /* Missing context disables the preference, not the valid search queries. */ }
      continue;
    }
    const im = line.match(/^INTENT\s*[:：]\s*(.+)$/i);
    if (im) {
      intent = sanitize(im[1], MAX_INTENT_LEN);
      continue;
    }
    const qm = line.match(/^Q\s*\d*\s*(\*?)\s*[:：]\s*(.+)$/i);
    if (qm) {
      const q = sanitize(qm[2]);
      if (!q) continue;
      const key = q.toLowerCase();
      if (qm[1]) marked.add(key);
      if (seen.has(key)) continue;
      seen.add(key);
      if (queries.length < MAX_QUERIES) queries.push(q);
    }
  }
  const focusQueryIndex = marked.size === 1 ? queries.findIndex(q => marked.has(q.toLowerCase())) : -1;
  return { intent, queries, ...(queryPeople ? { queryPeople } : {}),
    ...(focusQueryIndex >= 0 ? { focusQueryIndex } : {}), ...(context ? { context } : {}) };
}

function sanitize(text: string, maxLength = MAX_QUERY_LEN): string {
  return String(text || '')
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** 同轮重生成只分析最新用户输入及其之前的剧情，不把待替换的回答当成新输入。 */
export function recallInputChat(chat: STMessage[]): STMessage[] {
  for (let i = chat.length - 1; i >= 0; i--) {
    if (chat[i]?.is_user) return chat.slice(0, i + 1);
  }
  return chat;
}

/**
 * 执行查询重写。未配置或请求失败时抛错,召回侧结束本轮而不降级改写。
 * 仅传输改走宿主低层 /generate 转发;不调用 generateRaw、不使用主 API 预设。
 * 渠道地址/密钥仍按原设置解析,可留空复用 embedding。
 */
export async function rewriteQuery(signal?: AbortSignal, inputChat?: STMessage[], request = queryContextRequest()): Promise<RewriteResult> {
  const ep = resolveVectorModel('queryRewrite');
  if (!ep.model) throw new Error('Query 重写模型未配置');
  const baseUrl = chatCompletionsBase(ep.url);
  if (!baseUrl) throw new Error('Query 重写地址未配置');

  const ctx = getContext();
  if (typeof ctx?.getRequestHeaders !== 'function') throw new Error('Query 重写宿主请求接口不可用');
  const chat = inputChat ?? recallInputChat(ctx?.chat ?? []);
  if (!chat.length) throw new Error('无对话上下文可重写');

  const { messages, eventIds } = buildMessages(chat, ctx, request);
  const queryParams = {
    temperature: 0.1,
    top_p: 0.8,
    max_tokens: apiSettings.vector.queryRewriteMaxTokens,
    stream: false,
    enable_thinking: false,
  };

  const resp = await fetchWithTimeoutRetry(
    '/api/backends/chat-completions/generate',
    {
      method: 'POST',
      headers: ctx.getRequestHeaders(),
      body: JSON.stringify({
        chat_completion_source: 'custom',
        custom_api_format: 'openai_compat',
        custom_url: baseUrl,
        // quiet 保留宿主的 HTTP 失败状态,而非主生成兼容路径的合成成功消息。
        type: 'quiet',
        tool_choice: 'none',
        model: ep.model,
        messages,
        ...queryParams,
        // custom 源不读 proxy_password;明确覆盖宿主 Custom secret,包括空 key。
        custom_include_headers: JSON.stringify({ Authorization: `Bearer ${ep.key || ''}` }),
        // 宿主 allowlist 会丢 enable_thinking。最终 include 保留原采样/思考参数。
        custom_include_body: JSON.stringify(queryParams),
        // TT 007abf7 的 DeepSeek v4 适配会额外注入 thinking:enabled;原请求没有该字段。
        custom_exclude_body: JSON.stringify(['thinking']),
      }),
    },
    { timeoutSec: ep.timeoutSec, retries: ep.retries, label: 'Query 重写', externalSignal: signal },
  );
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error(`Query 重写 API ${resp.status}: ${t.slice(0, 200)}`);
  }
  const json = await resp.json().catch(() => { throw new Error('Query 重写返回无效 JSON'); });
  if (json?.error) {
    const message = typeof json.error === 'string' ? json.error : json.error.message || '未知错误';
    throw new Error(`Query 重写 API 返回错误:${String(message).slice(0, 200)}`);
  }
  const content = json?.choices?.[0]?.message?.content;
  const raw = typeof content === 'string' ? content : '';
  if (!raw.trim()) throw new Error('Query 重写返回空内容');

  const parsed = parseResponse(raw);
  if (!parsed.queries.length) throw new Error('Query 重写未解析出任何检索 query');
  if (!request.people && !request.events) delete parsed.context;
  if (parsed.context) {
    if (!request.people) parsed.context.participants = [];
    // Restrict the answer to the exact directory sent with this request. The
    // recall caller still verifies its host/branch/settings before using it.
    parsed.context.eventIds = parsed.context.eventIds.filter(id => eventIds.has(id));
  }
  return parsed;
}

interface ContextRequest { people: boolean; events?: EventHint[] }

/** Both preferences share one Query request. Reuse its exact event directory for the cache key. */
export function queryContextRequest(cfg = apiSettings.vector.recall, summaries = true): ContextRequest {
  if (!summaries || !cfg.bm25Candidates) return { people: false };
  const people = (cfg.localContextEnabled && cfg.localParticipantWeight > 0) || (cfg.rrfCount > 0 && cfg.rrfContextEnabled);
  const events = cfg.localContextEnabled && cfg.rrfAssociationBoost > 0 ? currentEventHints() : undefined;
  return { people, events: events?.length ? events : undefined };
}

function contextProtocol({ people, events }: ContextRequest): string {
  if (!people && !events) return '';
  const example = JSON.stringify({ participants: people ? ['当前正文实际在场人物的规范名字'] : undefined,
    eventIds: events ? [] : undefined });
  const lines = [`本轮在 PEOPLE 行之后追加一行 CONTEXT: ${example}。`];
  if (people) lines.push('只从最新正文判断当前场景，participants 只填主名，仅被提及或只出现在历史摘要中的人不算在场，身份不明时留空。');
  if (events) lines.push('高概率相关才填事件ID，只能引用目录已有ID，拿不准留空。没有相关事件时 eventIds 为空。计划/悬念关联已停用，不输出 planIds。',
    '事件ID只用于额外召回偏好，不写入 Q，不因目录出现某事件就让所有查询围绕它，仍保持原有多角度检索。');
  return lines.join('\n');
}

function contextParticipants(chat: STMessage[], st: ReturnType<typeof deriveMemory>, ctx: STContext) {
  const names = new Set<string>();
  for (const name of [ctx.name1, ctx.name2]) if (name) names.add(name);
  for (const npc of st.npcs) {
    if (names.size >= 200) break;
    if (npc.name) names.add(npc.name);
  }
  for (const message of chat) {
    if (names.size >= 200) break;
    for (const name of getLeaf(message)?.tags?.participants ?? []) {
      if (name) names.add(name);
      if (names.size >= 200) break;
    }
  }
  return [...names];
}
