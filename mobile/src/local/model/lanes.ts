// Two lanes over one model. Each lane takes one call at a time, in order; the chat lane and the work lane run side by
// side (the model holds a slot for each), so a reply to the person never waits for a task's step to finish, and two
// tasks cannot both take the slot the chat needs.
import type { Ask, Lane, LocalModel } from './types'

export function inLanes(model: LocalModel): LocalModel {
  const tail: Record<Lane, Promise<unknown>> = { chat: Promise.resolve(), work: Promise.resolve() }
  return {
    ...model,
    name: model.name,
    window: model.window,
    ask(a: Ask) {
      const lane = a.lane ?? 'chat'
      const run = tail[lane].then(() => model.ask(a))
      tail[lane] = run.catch(() => undefined)
      return run
    },
  }
}
