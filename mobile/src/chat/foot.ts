// The room under the message field. A phone keeps a strip at the foot of the screen for its home bar, and the field
// sits above it. With the keyboard up, the keyboard covers that strip, so keeping the room as well left a band of
// empty paper between the field and the keyboard (the owner's iPhone, 2026-12-12). These are the rules, with
// nothing of the phone in them.

/** How much room to leave under the field: the home bar's, and none while the keyboard is up. */
export const footRoom = (keyboardUp: boolean, inset: number): number => (keyboardUp ? 0 : inset)

/**
 * Which of the phone's events say the keyboard is up or down. An iPhone says when it is about to move, so the room
 * changes with the keyboard's slide. Android says only once it has moved.
 */
export const keyboardEvents = (os: string): { up: 'keyboardWillShow' | 'keyboardDidShow'; down: 'keyboardWillHide' | 'keyboardDidHide' } =>
  os === 'ios' ? { up: 'keyboardWillShow', down: 'keyboardWillHide' } : { up: 'keyboardDidShow', down: 'keyboardDidHide' }
