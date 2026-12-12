// What a long press on a message offers. A rule with nothing of the phone in it.
import type { ChatItem } from '@shared/chat'

/** The reactions offered at once, as a messenger offers them. */
export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏']

export interface Actions { react: boolean; reply: boolean; copy: boolean }

/**
 * A message the server has stored can be answered and reacted to: both name it by its id there. One still being
 * sent has no such id yet. Words can be copied. A call and a line of the chat's own (someone joined) offer nothing.
 */
export function actionsFor(item: ChatItem): Actions | undefined {
  if (item.kind === 'call' || item.kind === 'note') return undefined
  const stored = !item.id.startsWith('p:')
  return { react: stored, reply: stored, copy: !!item.text }
}
