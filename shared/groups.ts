// What a group chat is called and what exiting one does, said once for the web client and the app.

/** The longest name a group takes (the server cuts to the same length, src/web/chat.ts). */
export const GROUP_NAME_MAX = 60

/** A group's name as it is kept: its spaces made single, its ends trimmed, cut to the longest it may be. */
export const groupName = (typed: string) => typed.replace(/\s+/g, ' ').trim().slice(0, GROUP_NAME_MAX)

/**
 * What exiting a group is called and what it does, asked before it is done. Someone alone in a group is deleting
 * it, with everything said in it, and is told so.
 */
export function exitWords(name: string, alone: boolean): { title: string; text: string; button: string } {
  return alone
    ? { title: `Delete "${name}"?`, text: 'You are the only one in it, so exiting deletes the group and everything said in it. Its invite link stops working. This cannot be undone.', button: 'Delete group' }
    : { title: `Exit "${name}"?`, text: 'You stop getting its messages, and the others see that you left. You can come back with its invite link.', button: 'Exit group' }
}
