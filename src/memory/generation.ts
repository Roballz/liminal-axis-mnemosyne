import { engineActiveHere } from '@/api/settings';
import { dailyInstalled, hostScope, syncDaily, preparePromptHistory } from '@/mnemosyne/bridge';
import { ReplyFinalityError, replyBlockerText } from '@/mnemosyne/reply-finality';
import { getContext } from '@/st/context';
import { handleGenerationIntercept } from './engine';
import { refreshInjection, type SceneInjectionMemo } from './inject';
import { runVectorRecall, shouldRecallForType, type RecallArchive, type RecallResult } from './vector/recall';
import { armPromptCheck, recordPause, type GenerationTrace } from './generation-diagnostics';

function archiveProblem(error: unknown) {
  if (error instanceof ReplyFinalityError && error.blocker) {
    const { floor, swipe, reason } = error.blocker;
    return `#${floor}（swipe ${swipe + 1}）${replyBlockerText[reason]}`;
  }
  if (error instanceof Error && /聊天已改变|归档通知已取消/.test(error.message)) return '同步期间聊天已变化';
  if (error instanceof Error && /绑定|手动删除|分支/.test(error.message)) return '档案绑定异常';
  return '档案同步失败';
}

/** The host awaits this interceptor before assembling the main prompt. */
export async function prepareGeneration(abort: (immediately: boolean) => void, type: string | undefined): Promise<void> {
  const scope = hostScope(), chat = getContext()?.chat;
  const sameChat = () => {
    if (hostScope() === scope && getContext()?.chat === chat) return true;
    abort(true);
    return false;
  };
  const trace: GenerationTrace = {
    type: ['swipe', 'regenerate', 'continue'].includes(type ?? '') ? type! : 'normal',
    floors: chat?.length ?? 0, archive: '未同步', recall: '跳过', stage: '生成准备',
  };
  const pause = (reason: string) => {
    abort(true);
    recordPause(trace, reason);
  };
  const memo: SceneInjectionMemo = {};
  let archive: RecallArchive | undefined;
  try {
    if (await handleGenerationIntercept(type, abort) || !sameChat()) return;
    const recall = shouldRecallForType(type);
    if (!recall && type !== 'continue') return;
    if (engineActiveHere() && dailyInstalled() && scope) {
      trace.stage = '归档';
      try {
        archive = { view: await syncDaily(memo) };
        trace.archive = '已同步';
      } catch (error) {
        archive = { error };
        trace.archive = archiveProblem(error);
        console.warn('[Mnemosyne] 生成前完整归档暂不可用', error);
      }
      if (!sameChat()) return;
      trace.stage = '前情核验';
      if (await preparePromptHistory(type, trace) && 'error' in archive) {
        archive.prefix = true;
        trace.archive = '已核验 swipe 前缀';
      }
      if (!sameChat()) return;
    }
    trace.before = memo.history;
    trace.stage = '召回';
    let result: RecallResult = { status: '跳过' };
    if (recall) {
      try { result = await runVectorRecall(undefined, archive); }
      catch { result = { status: '召回失败', reason: '执行异常' }; }
      if (!sameChat()) return;
    }
    if (!engineActiveHere()) return;
    trace.recall = result.status;
    if (result.reason) trace.recallReason = result.reason;
    const reasons: string[] = [];
    if (result.status === '召回失败' || result.status === '已取消')
      reasons.push(result.status === '已取消' ? result.reason || '召回已取消' : `召回失败（${result.reason ?? '未知阶段'}）`);
    const ctx = getContext(), slots = ctx?.extensionPrompts;
    if (result.text && slots && slots.mnemosyne_vector_recall?.value !== result.text) reasons.push('召回结果未写入');
    if (archive && dailyInstalled() && ctx) {
      trace.stage = '前情写入';
      // 同步后只在放行前重新核验一次，不回填已失效的旧文本。
      const final = refreshInjection(memo);
      trace.after = memo.history;
      trace.slot = !slots ? '不可读' : final?.written ? '写入一致' : '写入不一致';
      if (!final) reasons.push('前情注入接口不可用');
      else if ('error' in archive && !archive.prefix) reasons.push(`前情无法核验（${trace.prefixIssue || trace.archive}）`);
      else if (!final.history && (final.stats.candidates || final.stats.missing || trace.before?.chars))
        reasons.push(final.stats.source === '档案权限失效' ? '前情核验已失效' :
          final.stats.missing ? '隐藏楼层缺少有效摘要' : '前情未注入，检查待审核摘要');
      else if (!final.written) reasons.push('前情写入后与 TT 提示槽不一致');
      if (!reasons.length && final?.history) armPromptCheck(ctx, trace, final.history);
    }
    if (reasons.length) {
      if (reasons.length === 1 && reasons[0].startsWith('召回')) trace.stage = '召回';
      pause(reasons.join('，'));
    }
  } catch {
    if (sameChat() && engineActiveHere()) pause(`${trace.stage}异常`);
  }
}
