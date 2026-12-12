// The one call the app can be on (issue #359): to the person's own Impulse, or to the Impulse of someone they
// trust. It follows the steps in steps.ts and carries the sound between the socket and the phone (engine.ts). The
// call lives here and not in a screen, so leaving the call's screen leaves the call going, as a phone call does.
import { useSyncExternalStore } from 'react'
import { AudioModule } from 'expo-audio'
import { NOT_YET, STOP_MESSAGE, callIsFor, mediaMessage, readMessage, socketFor, startMessage, toBase64 } from '@shared/call'
import { callName } from '@shared/trusted'
import { api, reason } from '@/lib/api'
import { API } from '@/lib/env'
import { open, type Sound } from './engine'
import { NO_MICROPHONE, callStep, onCall, type CallAt, type CallEvent } from './steps'

/** Who is called: nobody named for the person's own Impulse, or a trusted person, for theirs. */
export interface Callee { userId: string; name: string }
export interface CallState { at: CallAt; to?: Callee; since?: number; muted: boolean; speaker: boolean; why?: string }

let state: CallState = { at: 'idle', muted: false, speaker: false }
const watchers = new Set<() => void>()
const set = (next: Partial<CallState>) => {
  state = { ...state, ...next }
  for (const w of watchers) w()
}
const watch = (w: () => void) => (watchers.add(w), () => void watchers.delete(w))
export const callState = () => state
export const useCall = (): CallState => useSyncExternalStore(watch, callState, callState)

/** The name on the call's screen and in its notification. */
export const calleeName = (to?: Callee) => callName(to)

// What the call holds while it runs. `run` counts calls, so something that arrives late from a call that is over
// (a socket closing, the microphone opening) is known as stale and dropped.
let run = 0
let socket: WebSocket | undefined
let sound: Sound | undefined

function step(event: CallEvent, mine = run) {
  if (mine !== run) return
  const next = callStep(state.at, event)
  if (next.at !== state.at) set({ at: next.at, ...(next.at === 'live' ? { since: Date.now() } : {}) })
  if (next.do === 'ask') void ask(mine)
  if (next.do === 'ring') void ring(mine)
  if (next.do === 'stop') void stop()
}

async function ask(mine: number) {
  try {
    const p = await AudioModule.requestRecordingPermissionsAsync()
    if (!p.granted) set({ why: NO_MICROPHONE })
    step(p.granted ? 'allowed' : 'refused', mine)
  } catch {
    step('error', mine)
  }
}

async function ring(mine: number) {
  try {
    const made = await api<{ id: string; to?: string | null }>('/call', state.to ? { to: state.to.userId } : {})
    if (mine !== run || !onCall(state.at)) return
    // A server from before these calls would have rung their own Impulse: that is never shown under another name.
    if (!callIsFor(state.to?.userId, made)) {
      set({ why: NOT_YET })
      return step('error', mine)
    }
    const { id } = made
    // The sound opens before the socket, while the app is still on screen: Android lets a microphone that will be
    // used out of sight start only then.
    const opened = await open({
      title: calleeName(state.to),
      text: 'On a call',
      onFrame: (frame) => {
        if (mine === run && socket?.readyState === WebSocket.OPEN) socket.send(mediaMessage(toBase64(frame)))
      },
    })
    if (mine !== run || !onCall(state.at)) return void opened.close()
    sound = opened
    const ws = new WebSocket(socketFor(API))
    socket = ws
    ws.onopen = () => ws.send(startMessage(id))
    ws.onmessage = (e) => {
      if (mine !== run) return
      const m = readMessage(String(e.data))
      if (m?.event === 'media') {
        step('answered', mine)
        sound?.play(m.payload)
      } else if (m?.event === 'clear') sound?.clear()
    }
    ws.onerror = () => step('error', mine)
    ws.onclose = () => step('dropped', mine)
  } catch (e) {
    if (mine !== run) return
    // The reason is kept in the log: what the person is shown is a plain line.
    console.warn('[call] could not start', e)
    set({ why: reason(e) })
    step('error', mine)
  }
}

async function stop() {
  const ws = socket
  const s = sound
  socket = undefined
  sound = undefined
  try {
    if (ws?.readyState === WebSocket.OPEN) ws.send(STOP_MESSAGE)
    ws?.close()
  } catch {
    // The socket was already gone.
  }
  await s?.close()
}

/** Starts a call, unless one is already going on. */
export function startCall(to?: Callee) {
  if (onCall(state.at)) return
  run++
  state = { at: state.at, muted: false, speaker: false, ...(to ? { to } : {}) }
  step('start')
}

export const endCall = () => step('hangup')
/** Leaving the screen of a call that is over forgets it. */
export const closeCall = () => step('done')

export function setMuted(on: boolean) {
  sound?.mute(on)
  set({ muted: on })
}

export function setSpeaker(on: boolean) {
  set({ speaker: on })
  void sound?.speaker(on).catch(() => set({ speaker: !on }))
}
