// The one step offered to someone who has just signed up: connecting Google. It is offered once, right after the
// profile form, as on the web. Whether it is still to be shown is kept on the phone until they answer it either
// way, so closing the app in the middle does not lose the offer, and it is never shown again after.
import { useSyncExternalStore } from 'react'
import { kept, PERSON } from './store'

const KEY = `${PERSON}first-run`
let offered: boolean | undefined
const watching = new Set<() => void>()
const tell = () => watching.forEach((f) => f())

/** Reads what was kept, once, when the app starts. */
export function loadFirstRun() {
  void kept.get<boolean>(KEY).then((v) => {
    offered = !!v
    tell()
  })
}
/** The profile form was just finished: the step is to be shown. */
export async function startFirstRun() {
  offered = true
  tell()
  await kept.set(KEY, true)
}
/** They connected Google, or said not now: it is not shown again. */
export async function endFirstRun() {
  offered = false
  tell()
  await kept.remove(KEY)
}
/** Whether the step is to be shown. Undefined until what was kept has been read. */
export const useFirstRun = () => useSyncExternalStore((f) => (watching.add(f), () => void watching.delete(f)), () => offered, () => offered)
