// What a long press on a message offers, and where it sits. Rules with nothing of the phone in them.
//
// It follows Instinct's app (the owner's recording, 2026-12-12): the screen dims, the message stays where it was
// pressed, a pill of reactions sits just above it and a small card of choices just below it, both lined up with the
// message's own side.
import type { ChatItem } from '@shared/chat'

/** The reactions offered at once, Instinct's seven. "+" beside them opens MORE. */
export const QUICK = ['❤️', '👍', '👎', '😂', '‼️', '❓', '🙏']
/** The reactions behind "+", in rows of MORE_PER_ROW. */
export const MORE = ['😊', '😍', '🥰', '😮', '😢', '😭', '😅', '🤔', '😎', '🥳', '😴', '🙄', '👏', '🙌', '💪', '👌', '🤝', '👀', '🔥', '🎉', '✨', '💯', '✅', '❌']
export const MORE_PER_ROW = 6

export interface Actions { react: boolean; reply: boolean; copy: boolean; share: boolean }

/** Where a message is shown: the person's own chat with Impulse, one thread of it, or a group chat. */
export type Where = 'chat' | 'topic' | 'group'

/**
 * A message the server has stored can be answered and reacted to: both name it by its id there. One still being
 * sent has no such id yet. Words can be copied and shared. A call and a line of the chat's own (someone joined)
 * offer nothing. In the person's own chat, answering a message replies in a thread on it, which a mail never starts.
 * Inside a thread everything sent is already in it, so there is nothing more to answer with. A group chat has no
 * threads, and answers with a quoted line as before.
 */
export function actionsFor(item: ChatItem, where: Where = 'chat'): Actions | undefined {
  if (item.kind === 'call' || item.kind === 'note') return undefined
  const stored = !item.id.startsWith('p:')
  const reply = stored && (where === 'group' || (where === 'chat' && item.kind !== 'email'))
  return { react: stored, reply, copy: !!item.text, share: !!item.text }
}

export interface Rect { x: number; y: number; width: number; height: number }

/**
 * Where the message, its reactions and its choices are drawn. The message stays where it was pressed if all three
 * fit there. Near the top it moves down so the reactions fit, and near the foot it moves up so the choices fit. A
 * message taller than the room left is shown cut at the foot, so the menu never leaves the screen.
 */
export function placeMenu(o: { at: Rect; height: number; top: number; bottom: number; pill: number; card: number; gap: number }): { y: number; shownHeight: number; pillY: number; cardY: number } {
  const highest = o.top + o.gap + o.pill + o.gap
  const lowestFoot = o.height - o.bottom - o.gap - o.card - o.gap
  const shownHeight = Math.max(0, Math.min(o.at.height, lowestFoot - highest))
  const y = Math.max(highest, Math.min(o.at.y, lowestFoot - shownHeight))
  return { y, shownHeight, pillY: y - o.gap - o.pill, cardY: y + shownHeight + o.gap }
}

/** The left edge of something `width` wide, lined up with the message's left edge (theirs) or right edge (yours), inside the screen. */
export function alignTo(at: Pick<Rect, 'x' | 'width'>, mine: boolean, width: number, screenWidth: number, margin = 8): number {
  const left = mine ? at.x + at.width - width : at.x
  return Math.max(margin, Math.min(left, screenWidth - margin - width))
}
