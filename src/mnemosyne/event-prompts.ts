import { apiSettings } from '@/api/settings';
import { EVENT_PROGRESS_MAX_CHARS, EVENT_APPEND_PROMPT_MAX_CHARS } from '@/memory/limits';

/** Editable writing instructions; output constraints stay in the request protocol. */
export const EVENT_OVERVIEW_PROMPT = `overview 遵守输出约定中的字数上限，内容少时更短。
只记事件和事件标题相关的剧情概要和线索，与该事件无关旁支不记。每句/每段话都应因果相连。记录事件的核心变化、重要细节、关键决定与结果，以及对人物关系或重要转变有实质影响的细节。
主动舍弃琐碎小事、逐站行程、重复对话、装饰性动作和无后续影响的细节，不为凑字数扩写。
当原文/摘要来自多个时间段，以原文/摘要的时间戳为准，使用\`yyyy/m/dd hh:mm-hh:mm\`格式时间戳在总结中划分/标明每个时段的剧情。
如时间连续则合并时间戳将多段正文整合为连贯自然段落，如:2086/4/21 10:00-10:05 xxx;10:05-11:00 xxx。总结合并成2086/4/21 10:00-11:00 xxx。
如正文来自跨天跨时段，则:2086/4/24早晨，球球xxxx。2086/4/22晚间，xxxx。
输出前核对字数，超出则继续精简为完整语句。progress 仅概括本次新增进展，不超过${EVENT_APPEND_PROMPT_MAX_CHARS}字；无新增进展时为空字符串。`;

export const EVENT_LATEST_PROGRESS_PROMPT = `最新进展 latestProgress.text 不超过${EVENT_PROGRESS_MAX_CHARS}字，提炼整条事件链最近一次真实进展及当前结果，突出发生了什么变化，以及当前还停在哪一步，不重复整篇概要。
latestProgress.memory 选择这次真实进展的来源摘要ID。重复提及、重写概要不算新进展，不能借用本轮时间；没有明确进展时 latestProgress 为 null。
latestProgress.text 的剧情时间由程序从来源摘要单独附加，无需在 text 中填写，但 overview 仍需保留时间戳写法。`;

export const EVENT_OUTPUT_PROTOCOL = `事件任务输出约定：
用户已决定事件边界，绝对不要拆链、合链, 可新建事件，不修改摘要、人物、物品或表格。只描述本次指定的事件链。
仅输出 JSON：{"title":"标题","status":"open|resolved|dormant","keywords":["关键词"],"overview":"整条事件的精炼当前概要","progress":"仅本次新增内容的一段进展，不超过${EVENT_APPEND_PROMPT_MAX_CHARS}字","latestProgress":{"memory":"实际最近进展的来源摘要ID","text":"${EVENT_PROGRESS_MAX_CHARS}字以内的最新进展小结"}}。
latestProgress 必须为 null 或含 memory、text 的对象；memory 只能选本次材料中的有效摘要ID。时间由程序取该来源的剧情时间。
overview 非空，按本次动态写作目标精炼（含标点、数字、字母）；latestProgress.text 上限为${EVENT_PROGRESS_MAX_CHARS}字，无需写剧情时间；progress 不超过${EVENT_APPEND_PROMPT_MAX_CHARS}字，无新增进展时为空字符串。所有字段必须保留，不输出 JSON 以外的文字。`;

export function eventOverviewTarget(count: number): number {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('事件来源摘要数量无效');
  return count <= 20 ? 600 : count <= 40 ? 900 : count <= 60 ? 1200 : 1500;
}
export function buildEventInstruction(count = 1): string {
  const target = eventOverviewTarget(count);
  const expand = (s: string) => s.replace(/{{overviewTarget}}/g, String(target)).replace(/{{summaryCount}}/g, String(count));
  const writing = apiSettings.prompts.eventOverview.trim() || EVENT_OVERVIEW_PROMPT;
  const latest = apiSettings.prompts.eventLatestProgress.trim() || EVENT_LATEST_PROGRESS_PROMPT;
  return `${expand(writing)}\n\n${expand(latest)}\n\n${EVENT_OUTPUT_PROTOCOL}\n本事件链共有${count}条来源摘要，overview 写作目标不超过${target}字（含标点、数字、字母），不为凑字数扩写。目标独立于 overviewMaxChars 宽松写入校验线。`;
}
