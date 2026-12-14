// The model the tests use: it answers from a script, in order, and keeps what it was asked. A test scripts every call,
// so a change that asks the model one more time fails at once instead of quietly passing (as the server's
// ScriptedModel does). Never used outside tests and the design catalog.
import { ModelError, type Ask, type LocalModel } from './types'

export type Line = string | ModelError | ((a: Ask) => string)

export interface Scripted extends LocalModel {
  asked: Ask[]
  /** Adds lines to the end of the script. */
  more(...lines: Line[]): void
}

export function scripted(lines: Line[], window = 8192): Scripted {
  const queue = [...lines]
  const asked: Ask[] = []
  return {
    name: 'Scripted model',
    window,
    asked,
    more: (...l) => void queue.push(...l),
    async ask(a) {
      asked.push(a)
      const next = queue.shift()
      if (next === undefined) throw new Error(`Scripted model: the script ran out (call ${asked.length}). A test must script every model call. Asked: ${a.prompt.slice(0, 200)}`)
      if (next instanceof ModelError) throw next
      return typeof next === 'function' ? next(a) : next
    },
  }
}
