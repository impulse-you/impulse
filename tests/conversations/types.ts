export interface Turn {
  say: string
  /** What a good reply contains, in plain words. */
  expect: string
  maxWords: number
  maxMessages: number
}
export interface Conversation {
  name: string
  turns: Turn[]
}
