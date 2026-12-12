// Where the layout changes from one screen at a time (a phone) to the list beside the conversation (a computer).
//
// It was 640 pixels, which put a tablet held upright (744 to 834 wide) in the computer's layout: the list took
// half of a narrow screen and left the conversation a strip (the owner, 2026-12-12). So the two-pane layout starts
// at 900: a tablet upright is laid out as a phone is, and the same tablet on its side (1024 and up) gets both panes.
//
// The stylesheet's `sm` breakpoint is the same number (web/src/styles.css), and tests/width.test.ts holds the two
// equal, so the page and its code can never disagree about which layout is on screen.

/** The narrowest window, in pixels, that gets the list beside the conversation. */
export const SPLIT_FROM = 900
/** A window laid out one screen at a time. */
export const PHONE = `(max-width: ${SPLIT_FROM - 1}px)`
/** A window with the list beside the conversation. */
export const WIDE = `(min-width: ${SPLIT_FROM}px)`
