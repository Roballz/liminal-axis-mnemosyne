import { apiSettings, getChannelForTask, type ApiChannel, type TaskType } from './settings';
import { isInappropriateContentError, mainApiAvailable, requestCompletion, requestViaMainApi,
  type ChatMsg, type RequestOptions } from './client';

export interface TaskSendOptions extends RequestOptions {
  /** Reuse the caller's source guard immediately before sending the same input to a backup. */
  beforeFallback?: () => void;
}
export interface TaskSender {
  omitPrefill?: boolean;
  send: (messages: ChatMsg[], options?: TaskSendOptions) => Promise<string>;
  label: string;
}

const snapshot = (channel: ApiChannel): ApiChannel => ({ ...channel, excludeParams: [...channel.excludeParams] });

/** Only the summary engine opts in; other users of these channels keep their existing transport. */
export function resolveTaskSender(task: TaskType): TaskSender | { error: string } {
  const selected = getChannelForTask(task);
  const primary = selected ? snapshot(selected) : null;
  if (!primary && !mainApiAvailable()) {
    return { error: '未指派副 API 渠道,且当前主 API 不可用(请填好主 API 后重试,或为本任务单独指派渠道)' };
  }
  const fallback = apiSettings.fallbacks[task];
  const selectedBackup = fallback?.enabled
    ? apiSettings.channels.find(channel => channel.id === fallback.channelId) : undefined;
  const backup = selectedBackup && selectedBackup.id !== primary?.id && selectedBackup.url.trim() && selectedBackup.model.trim()
    ? snapshot(selectedBackup) : null;
  return {
    omitPrefill: primary?.prefill === false,
    label: primary ? `渠道「${primary.name}」(${primary.model})` : '主 API(主界面当前在用)',
    async send(messages, options = {}) {
      options.signal?.throwIfAborted();
      try {
        return await (primary ? requestCompletion(primary, messages, options) : requestViaMainApi(messages, options));
      } catch (error) {
        if (!backup || options.signal?.aborted || !isInappropriateContentError(error)) throw error;
        options.beforeFallback?.();
        options.signal?.throwIfAborted();
        // No recursive catch: backup failures return to the caller's original retry/error flow.
        return requestCompletion(backup, messages, options);
      }
    },
  };
}

/** Never silently redirect floor text to another endpoint if the saved selector disappears. */
export function resolveFilterSender(): TaskSender {
  const id = apiSettings.floorFilter.channelId;
  const channel = id ? apiSettings.channels.find(c => c.id === id) : getChannelForTask('summary');
  if (channel && channel.url.trim() && channel.model.trim()) {
    const target = snapshot(channel);
    return { label: target.name + ' · ' + target.model, send: (messages, opts) => requestCompletion(target, messages, opts) };
  }
  if (id || channel || apiSettings.assignments.summary) throw new Error('筛选渠道已失效，请在设置 → 副 API 重新选择');
  if (!mainApiAvailable()) throw new Error('筛选需要一个可用的摘要或副 API 渠道');
  return { label: '主 API', send: requestViaMainApi };
}
