import { engineActiveHere } from '@/api/settings';
import { dailyInstalled, hostScope, syncDaily, preparePromptHistory } from '@/mnemosyne/bridge';
import { getContext } from '@/st/context';
import { handleGenerationIntercept } from './engine';
import { refreshInjection, type SceneInjectionMemo } from './inject';
import { runVectorRecall, shouldRecallForType, type RecallArchive } from './vector/recall';

/** 宿主在组装提示词前 await；基础记忆同步不能依赖可选的向量召回。 */
export async function prepareGeneration(abort: (immediately: boolean) => void, type: string | undefined): Promise<void> {
  const scope = hostScope(), chat = getContext()?.chat;
  const sameChat = () => {
    if (hostScope() === scope && getContext()?.chat === chat) return true;
    // 只中止旧生成；全局注入槽可能已经属于新聊天，不能由旧任务清除。
    abort(true);
    return false;
  };
  const memo: SceneInjectionMemo = {};
  let archive: RecallArchive | undefined;
  try {
    if (await handleGenerationIntercept(type, abort) || !sameChat()) return;
    if (!shouldRecallForType(type)) return;
    if (engineActiveHere() && dailyInstalled()) {
      try {
        // swipe/重新生成会立即撤销摘要权限；不要抢在防抖归档完成前读取空槽。
        archive = { view: await syncDaily(memo) };
      } catch (error) {
        archive = { error };
        // 保持既有归档失败降级：不重用失效摘要，不把可选记忆故障变成生成硬阻塞。
        console.warn('[柏宝书] 生成前记忆同步失败(仅使用仍有效的注入)', error);
      }
      if (!sameChat()) return;
      // Query 自行读取历史。新 swipe 只能取得当前轮已核验的历史前缀。
      try { await preparePromptHistory(type); }
      catch (error) { console.warn('[柏宝书] 生成前历史核对失败(不使用未核实摘要)', error); }
      if (!sameChat()) return;
    }
    try {
      await runVectorRecall(undefined, archive);
    } catch (error) {
      console.warn('[柏宝书] 召回异常，继续使用基础记忆', error);
    }
    if (!sameChat()) return;
    // 同步成功时已经注入过。把原本紧随同步的重复刷新移到放行前，
    // 只按当前权限重建基础槽，绝不回填旧文本或重新授予 swipe 权限。
    if (archive && engineActiveHere() && dailyInstalled()) refreshInjection(memo);
  } catch (error) {
    if (!sameChat()) return;
    console.error('[柏宝书] 生成拦截器异常(放行本次生成)', error);
  }
}
