// What was said on a call is shown under the call's row in the chat. A call of a few minutes runs to dozens of
// lines, which filled the screen (the owner, 2026-12-12). So it is shown short, and the rest opens on a tap. This is
// the rule for when there is a rest to open, with nothing of the phone in it.

/** How many lines of a transcript show before "Show more". */
export const SHORT_LINES = 3
/** About how many characters fit on those lines in a message on a phone. */
const SHORT_CHARS = 150

/** Whether a transcript is longer than what is shown short, so that it needs "Show more". */
export const isLong = (text: string): boolean => text.split('\n').length > SHORT_LINES || text.length > SHORT_CHARS

export const SHOW_MORE = 'Show more'
export const SHOW_LESS = 'Show less'
