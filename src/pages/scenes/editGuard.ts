import { latestLeaf } from '@/memory/apply';
import type { MemScene } from '@/memory/types';
import { hostScope } from '@/mnemosyne/bridge';
import { getContext } from '@/st/context';

/** Check only on explicit actions. Never move an open form to a different save target. */
export function captureSceneTarget(node?: MemScene) {
  const scope = hostScope(), chat = getContext()?.chat;
  const anchor = latestLeaf();
  const message = chat?.[anchor?.index ?? -1], swipe = message?.swipe_id ?? 0;
  const tail = chat?.at(-1), tailSwipe = tail?.swipe_id ?? 0;
  const text = node?.overview?.text, enabled = node?.overview?.enabled;
  const desc = node?.desc, position = node?.position;
  return (live?: MemScene) => {
    if (!chat || !anchor || scope !== hostScope() || chat !== getContext()?.chat
      || chat[anchor.index] !== message || (message?.swipe_id ?? 0) !== swipe
      || chat.at(-1) !== tail || (tail?.swipe_id ?? 0) !== tailSwipe) return false;
    const current = latestLeaf();
    if (current?.index !== anchor.index || current.leaf !== anchor.leaf) return false;
    return !node || (live?.id === node.id && live.overview?.text === text && live.overview?.enabled === enabled
      && live.desc === desc && live.position === position);
  };
}
