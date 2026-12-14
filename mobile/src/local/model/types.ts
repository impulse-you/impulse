// What the rest of the app knows of a language model: one small contract, so the model on the phone, the one on a
// developer's computer and the scripted stand-in in the tests are interchangeable, and changing models is one file.
// The engine never hands the model a loop of its own. Each call is one narrow job: a reply in words, or an answer in
// a fixed shape (a JSON schema, which the runtime enforces while it writes).

/** A JSON schema, in the subset the engine writes (objects, strings, numbers, booleans, arrays and lists of words). */
export type Schema = Record<string, unknown>

export interface Ask {
  /** Who the model is and the rules it keeps. Short: the window is small. */
  system: string
  /** The job, with everything code gathered for it. */
  prompt: string
  /** When given, the answer is JSON in this shape. */
  schema?: Schema
  /** The most the answer may take, in tokens. */
  maxTokens: number
  /** 0 for picking and filling in, a little more for writing to the person. */
  temperature?: number
  /**
   * Which lane the call runs in. The chat has a lane of its own, so a reply never waits behind work; everything a task
   * does goes in the work lane. Calls in one lane go one at a time; the two lanes run side by side.
   */
  lane?: Lane
  signal?: AbortSignal
}

export type Lane = 'chat' | 'work'
/** How many lanes the model runs at once: one for the chat, one for work. */
export const LANES = 2

export interface LocalModel {
  /** What the person is told is answering ("Gemma 4 E2B on this phone"). */
  readonly name: string
  /** Tokens it holds at once, the question and the answer together. */
  readonly window: number
  ask(a: Ask): Promise<string>
  /** Stops an answer being written (the app left the screen). The call then fails as 'stopped'. */
  stop?(): Promise<void>
  /** Lets go of the memory it holds. */
  release?(): Promise<void>
}

/**
 * Why a call failed, as the engine acts on it: busy is tried again, too long is cut down and tried once more, stopped
 * waits for the app to come back, unavailable is said to the person, confused is an answer that was not the shape.
 */
export type Trouble = 'busy' | 'too_long' | 'stopped' | 'unavailable' | 'confused'

export class ModelError extends Error {
  readonly kind: Trouble
  constructor(kind: Trouble, message: string) {
    super(message)
    this.kind = kind
  }
}

/** Tokens a text takes, estimated without the model's own counter: about three characters a token in Latin script. */
export function tokensOf(text: string): number {
  let wide = 0
  for (const ch of text) if (ch.codePointAt(0)! > 0x2fff) wide++
  return Math.ceil((text.length - wide) / 3 + wide)
}
