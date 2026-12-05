// Voice notes, as WhatsApp has them: a player with play, a bar to drag to any point, the length and a speed
// switch (1×, 1.5×, 2×); and a recorder that records while the mic is held, cancels on a slide left, and
// locks on a slide up (or a tap) so it can be finished hands-free.
import { habits } from '@/lib/habits'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { AndroidSend, IosSend, MaterialSend, SymbolDelete, SymbolLock, SymbolLockOpen, SymbolMic, SymbolMicOutline, SymbolPlay } from '@/components/chat/wa-icons'
import { Button } from '@/components/ui/button'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronUp, Lock, Mic, Pause, Play, Trash2 } from 'lucide-react'
import { clock } from '@/lib/chat'
import { level, toBars } from '@/lib/waveform'
import { hapticTap, slideSwitchFollow, slideSwitchPlace, slideSwitchRest, tick } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { claimSound, nextRate, play, seek, toggle, useVoicePlayer, type Note } from '@/lib/voice-player'
import { realShape } from '@/lib/real-shape'

export { claimSound } from '@/lib/voice-player'

/** A fixed pattern of bars, from the address, so a note looks the same every time it is drawn. */
function bars(seed: string, n = 36): number[] {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return Array.from({ length: n }, () => {
    h = Math.imul(h ^ (h >>> 13), 1597334677)
    return 0.25 + ((h >>> 0) % 1000) / 1333
  })
}

/**
 * A voice note's bubble: play, its shape to tap or drag to any point, the time, a speed switch (1×, 1.5×,
 * 2×), and a small mic that turns blue once it has been listened to. It is a view of the app's one player
 * (lib/voice-player.ts), so a note keeps playing after its chat is closed, shown in a bar on the other screens.
 * A note recorded elsewhere (on WhatsApp, or Impulse's own spoken reply) has its real shape worked out on the
 * phone the first time it comes into view (lib/real-shape.ts); a made-up one is shown until then.
 */
/**
 * The mic on a voice note's picture: solid, in the note's own grey, ringed in the bubble's colour so it stands off
 * the picture (the owner did not want an outline, nor blue or green, 2026-12-04). A note from someone else not yet
 * listened to has it at full ink, as WhatsApp marks one apart until it is played.
 */
function NoteMic({ heard, mine }: { heard: boolean; mine: boolean }) {
  const ring = mine ? 'var(--chat-out)' : 'var(--chat-in)'
  return (
    <svg viewBox="0 0 24 24" className={cn('absolute -bottom-0.5 -right-1 size-[19px]', heard ? 'text-[var(--chat-meta)]' : 'text-[var(--chat-ink)]')} role="img" aria-label={heard ? 'Listened' : 'Not listened yet'}>
      <g stroke={ring} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill={ring}>
        <rect x="8" y="2" width="8" height="13" rx="4" />
        <path d="M5 11a7 7 0 0 0 14 0" fill="none" />
        <path d="M12 18v3.5" />
      </g>
      <rect x="8" y="2" width="8" height="13" rx="4" fill="currentColor" />
      <path d="M5 11a7 7 0 0 0 14 0" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M12 18v3.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

export function VoicePlayer({ src, mine, waveform, seconds, id, thread, from, meta, face }: { src: string; mine: boolean; waveform?: number[]; seconds?: number; id?: string; thread?: string; from?: string; /** The message's time and ticks, at the right of the line under the shape, as WhatsApp sets them. */ meta?: ReactNode; /** The sender's picture, at the left, as WhatsApp shows it. */ face?: ReactNode }) {
  const p = useVoicePlayer()
  const note: Note = { id: id ?? src, thread: thread ?? '', src, from: from ?? '', ...(seconds ? { seconds } : {}) }
  const current = p.note?.id === note.id
  const on = current && p.playing
  const at = current ? p.at : 0
  const len = (current && p.len) || seconds || 0
  const played = p.heard.has(note.id)
  const box = useRef<HTMLDivElement>(null)
  const [shape, setShape] = useState(() => (waveform?.length ? waveform.map((v) => Math.max(0.12, v / 100)) : bars(src)))
  useEffect(() => {
    if (waveform?.length || !box.current || !id) return
    return realShape(box.current, src, id, (b) => setShape(b.map((v) => Math.max(0.12, v / 100))))
  }, [src, id]) // eslint-disable-line react-hooks/exhaustive-deps
  const dragged = useRef<{ x: number; moved: boolean } | undefined>(undefined)
  /** Where a touch on the shape lands; the first few percent mean the very start (Signal's rule). */
  const spot = (f: number) => (f < 0.04 ? 0 : Math.min(1, f))
  const done = len ? at / len : 0
  const peak = Math.max(0.01, ...shape)
  if (current && p.failed) return <div className="py-1 text-[13px] italic text-[var(--chat-meta)]">This voice note can't be played on this device.</div>
  return (
    // WhatsApp's voice note (the owner's screenshots, 2026-12-04): the sender's picture with its mic at the left, a
    // large play button, the shape; under the shape, the length (and the speed while it plays) at the left and the
    // time at the right. The picture is in the note, so none beside it (bubble.tsx): not shown twice.
    <div className="py-0.5" onClick={(e) => e.stopPropagation()}>
    <div className="flex items-center gap-2.5">
      {/* WhatsApp's left (the owner's screenshot, 2026-12-04): the sender's picture with a mic on its corner, blue
          once the note has been listened to. It stays while the note plays (the owner did not want it gone): the
          speed is under the shape, beside the length. */}
      <span className="relative flex size-11 shrink-0 items-center justify-center">
        <span className="block size-11 overflow-hidden rounded-full" aria-hidden>{face}</span>
        <NoteMic heard={played || !!mine} mine={!!mine} />
      </span>
      <button type="button" onClick={() => toggle(note)} className="flex size-10 shrink-0 items-center justify-center text-[var(--chat-meta)]" aria-label={on ? 'Pause voice note' : 'Play voice note'}>
        {on ? <Pause className="size-7 fill-current" /> : <Play className="size-7 fill-current" />}
      </button>
      <div ref={box} className="min-w-0 flex-1">
        <div
          role="slider"
          tabIndex={0}
          aria-label="Position in voice note"
          aria-valuemin={0}
          aria-valuemax={Math.round(len)}
          aria-valuenow={Math.round(at)}
          className="relative flex h-7 cursor-pointer touch-none items-center justify-between"
          onPointerDown={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            dragged.current = { x: e.clientX, moved: false }
            seek(note, spot((e.clientX - r.left) / r.width))
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const r = e.currentTarget.getBoundingClientRect()
            if (dragged.current && Math.abs(e.clientX - dragged.current.x) > 4) dragged.current.moved = true
            seek(note, spot((e.clientX - r.left) / r.width))
          }}
          onPointerUp={() => {
            // A tap on the shape (not a drag along it) also plays from there, as Signal does.
            const d = dragged.current
            dragged.current = undefined
            if (d && !d.moved && !on) play(note)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') seek(note, (at + 5) / (len || 1))
            if (e.key === 'ArrowLeft') seek(note, (at - 5) / (len || 1))
          }}
        >
          {/* WhatsApp's shape (the owner's screenshot, 2026-12-04): thin bars evenly spaced, each scaled to the note's
              own loudest moment with a floor, so a quiet note still shows its shape (it was a row of dots). */}
          {/* WhatsApp's (the owner's screenshot, 2026-12-04): the quiet stretches a row of dots, bars only where there is
              sound, so the shape of the speech stands out. */}
          {shape.map((h, i) => {
            // Under a fifth of the note's loudest moment is quiet: a dot.
            const level = Math.sqrt(h / peak)
            return <span key={i} className={cn('w-[3px] min-w-[2px] max-w-[3px] flex-1 rounded-full bg-current', i / shape.length < done ? '' : 'opacity-40')} style={{ height: h / peak < 0.2 ? '3px' : `${Math.round((0.2 + 0.7 * level) * 100)}%` }} />
          })}
          <span className={cn('absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current')} style={{ left: `${done * 100}%` }} />
        </div>
      </div>
    </div>
    <div className="flex h-5 items-center pl-[6.75rem] pr-1 text-[11.5px] text-[var(--chat-meta)]">
      <span className="tabular-nums">{clock(on || at ? at : len)}</span>
      {current && (on || p.rate !== 1) ? (
        <button type="button" onClick={nextRate} className="ml-2 flex h-5 min-w-9 items-center justify-center rounded-full bg-[var(--chat-press)] px-1.5 text-[11.5px] font-semibold text-[var(--chat-ink)]" aria-label={`Playback speed ${p.rate} times`}>
          {p.rate}x
        </button>
      ) : null}
      {meta ? <span className="ml-auto">{meta}</span> : null}
    </div>
    </div>
  )
}

/**
 * The kinds of sound this browser can record, best first. MP4 (AAC) plays on every phone, so it is used
 * wherever the browser can record it (iPhones always; newer Chrome too); otherwise WebM (Opus).
 */
export function recordingType(): string {
  if (typeof MediaRecorder === 'undefined') return ''
  for (const t of ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm']) if (MediaRecorder.isTypeSupported(t)) return t
  return ''
}

/** The longest a voice note may be, as in other messengers: ten minutes. */
export const MAX_SECONDS = 600

export interface Recording { blob: Blob; mime: string; seconds: number; /** Its shape, measured while it was recorded. */ waveform?: number[] }

/**
 * The mic button and, while recording, the bar that replaces the composer. Hold to record and let go to
 * send; slide left to cancel; slide up (or tap) to lock, then send or delete with the buttons. The mic
 * button stays the same element throughout a hold, so the finger lifting from it is heard.
 */
/** An iPhone or iPad (iPadOS reports itself as a Mac with touch). */
const apple = () => habits() === 'ios'

/**
 * Why the microphone would not open. On Android, Impulse records through Chrome, so the phone's own permission is
 * Chrome's, not Impulse's (the installed app's App info has no Microphone at all), and with it off Chrome refuses at
 * once without asking, saying "Permission denied by system" (the owner's Android phone, 2026-12-05: Continue led
 * straight to "blocked", pointing at Impulse's App info). Otherwise it is the site's own permission in the browser.
 */
type MicRefusal = 'system' | 'denied' | 'dismissed' | 'other'
function refusalOf(e: unknown): MicRefusal {
  const { name, message } = (e ?? {}) as { name?: string; message?: string }
  if (name === 'NotAllowedError' && /system/i.test(message ?? '')) return 'system'
  if (name === 'NotAllowedError' && /dismiss/i.test(message ?? '')) return 'dismissed'
  return name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'other'
}
/** What to tell the person when the microphone could not be opened: where to turn it on, on their device. */
function micProblem(e: unknown): string {
  const why = refusalOf(e)
  if (why === 'system') return 'The microphone is off for Chrome on this phone. Allow it in Settings › Apps › Chrome › Permissions › Microphone, then record again.'
  if (why === 'denied' || why === 'dismissed') {
    if (apple()) return 'The microphone is off for Impulse. Turn it on in your phone’s settings to record a voice note.'
    return 'The microphone is not allowed for Impulse. Tap the mic to see how to allow it.'
  }
  const name = (e as { name?: string })?.name
  return name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No microphone was found on this device.' : 'The microphone could not be started. It may be in use by another app. Try again.'
}

export function Recorder({ onDone, onState, disabled, small }: { onDone: (r: Recording) => void; onState: (recording: boolean) => void; disabled?: boolean; small?: boolean }) {
  const [phase, setPhase] = useState<'idle' | 'pressing' | 'holding' | 'locked' | 'trash'>('idle')
  const phaseRef = useRef(phase)
  phaseRef.current = phase
  const [secs, setSecs] = useState(0)
  const [dx, setDx] = useState(0)
  const [dy, setDy] = useState(0)
  const [error, setError] = useState<string>()
  const rec = useRef<{ r: MediaRecorder; chunks: Blob[]; start: number; stream: MediaStream; cancel: boolean; timer: number; levels: number[]; meter?: AudioContext; pausedMs: number; pausedAt: number; mime: string } | undefined>(undefined)
  const [live, setLive] = useState<number[]>([])
  // Locked, a recording can be paused, listened to, and carried on, as in WhatsApp.
  const [paused, setPaused] = useState(false)
  const [preview, setPreview] = useState<string>()
  const [previewOn, setPreviewOn] = useState(false)
  const [previewAt, setPreviewAt] = useState(0)
  const [atMax, setAtMax] = useState(false)
  const player = useRef<HTMLAudioElement>(null)
  /** How long has been recorded, pauses left out. */
  const elapsed = (x: NonNullable<typeof rec.current>) => (Date.now() - x.start - x.pausedMs - (x.pausedAt ? Date.now() - x.pausedAt : 0)) / 1000
  const origin = useRef<{ x: number; y: number; t: number } | undefined>(undefined)
  // The see-through switch over the mic on an iPhone (below): laid out from the finger as it lands, put back after.
  // Android's round mic is WhatsApp's 48 (the owner's screenshots, 2026-12-04).
  // On a computer the mic is a plain icon in the field, as WhatsApp Web's, the same 36 as Send.
  const micSize = !small ? 48 : habits() === 'ios' ? 32 : 36
  const micSwitch = useCallback((sw: HTMLInputElement | null) => {
    if (!sw) return
    sw.setAttribute('switch', '')
    const place = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t) slideSwitchPlace(sw, t.clientX, t.clientY, { left: 110, up: 70 })
    }
    const rest = () => slideSwitchRest(sw)
    // One tick per slide, however the finger wavers after it.
    const follow = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t) slideSwitchFollow(sw, t.clientX, t.clientY)
    }
    sw.addEventListener('touchstart', place, { passive: true })
    sw.addEventListener('touchmove', follow, { passive: true })
    sw.addEventListener('touchend', rest)
    sw.addEventListener('touchcancel', rest)
    return () => {
      sw.removeEventListener('touchstart', place)
      sw.removeEventListener('touchmove', follow)
      sw.removeEventListener('touchend', rest)
      sw.removeEventListener('touchcancel', rest)
    }
  }, [])

  // A press not yet a hold changes nothing on screen: a tap goes straight to the locked bar.
  useEffect(() => onState(phase !== 'idle' && phase !== 'pressing'), [phase, onState])
  // The app going to the background mid-recording: kept, paused, for when the person is back.
  useEffect(() => {
    const away = () => {
      if (document.visibilityState !== 'hidden' || !rec.current || phaseRef.current === 'idle') return
      origin.current = undefined
      setPhase('locked')
      pause()
    }
    document.addEventListener('visibilitychange', away)
    return () => document.removeEventListener('visibilitychange', away)
  }, [])
  useEffect(() => () => stop(true), [])

  // Impulse's own question before the phone's, or how to allow a blocked microphone (Android, computers).
  const [ask, setAsk] = useState<'prompt' | 'denied' | 'system'>()
  const lockedAt = useRef(0)
  // Android: locked by sliding up, WhatsApp's green lock shows a moment over the panel.
  const [lockFlash, setLockFlash] = useState(false)
  const allow = async () => {
    try {
      const m = await navigator.mediaDevices.getUserMedia({ audio: true })
      m.getTracks().forEach((t) => t.stop())
      setAsk(undefined)
      setError('The microphone is on. Hold the button to record.')
      window.setTimeout(() => setError(undefined), 4000)
    } catch (e) {
      // Each refusal says where to look, and one that is not a refusal at all (the microphone busy) is not called blocked.
      const why = refusalOf(e)
      if (why === 'system' || why === 'denied') return setAsk(why)
      setAsk(undefined)
      // The phone's question closed without an answer: the next tap on the mic asks again.
      if (why === 'other') {
        setError(micProblem(e))
        window.setTimeout(() => setError(undefined), 4500)
      }
    }
  }
  async function start(): Promise<boolean> {
    const mine = press.current
    setError(undefined)
    const type = recordingType()
    if (!type || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't record voice notes.")
      origin.current = undefined
      window.clearTimeout(pressTimer.current)
      setPhase('idle')
      return false
    }
    // Not yet asked, or blocked (Android, a computer): a dialog of Impulse's own first, as WhatsApp shows one, and
    // the phone's prompt only after its Continue. Asked during the hold, Android's prompt comes up under the finger,
    // is easily dismissed, and after a few dismissals Chrome blocks the microphone without asking again. An iPhone
    // asks during the hold and records.
    if (!apple()) {
      const state = await navigator.permissions?.query({ name: 'microphone' as PermissionName }).then((s) => s.state).catch(() => undefined)
      if (state === 'prompt' || state === 'denied') {
        // The press opened the dialog: its release must not lock a recording either.
        origin.current = undefined
        phaseRef.current = 'idle'
        setPhase('idle')
        setAsk(state)
        return false
      }
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      // Let go, cancelled or slid to the bin before the microphone was ready: nothing to record.
      if (mine !== press.current) {
        stream.getTracks().forEach((t) => t.stop())
        return false
      }
      // 32 kbit/s, as messengers record speech (Tinode uses 24, Sendbird 12): the browser's own default is
      // several times that, for no gain a voice can hear.
      const r = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 })
      const chunks: Blob[] = []
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data)
      // The microphone's level, sampled ten times a second: drawn live while recording, and kept as the note's shape.
      const levels: number[] = []
      let meter: AudioContext | undefined
      let read: (() => number) | undefined
      try {
        meter = new (window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)()
        // An iPhone may start it paused, outside the touch that began the recording: it reads silence until resumed.
        void meter.resume?.().catch(() => {})
        const an = meter.createAnalyser()
        an.fftSize = 512
        meter.createMediaStreamSource(stream).connect(an)
        const buf = new Uint8Array(an.fftSize)
        read = () => (an.getByteTimeDomainData(buf), level(buf))
      } catch {
        /* recorded without a shape */
      }
      const s = { r, chunks, start: Date.now(), stream, cancel: false, levels, meter, pausedMs: 0, pausedAt: 0, mime: type.split(';')[0]!, timer: window.setInterval(() => {
        if (s.pausedAt) return
        const now = elapsed(s)
        setSecs(now)
        // The longest a note may be: a hold sends what there is; a locked one pauses and can only be sent.
        if (now >= MAX_SECONDS) {
          if (phaseRef.current === 'holding') return stop(false)
          setAtMax(true)
          return pause()
        }
        if (read) {
          levels.push(read())
          // Enough to fill the widest of the bars (the computer's 44, the iPhone's 67): with 30 they stopped midway.
          setLive(levels.slice(-90))
        }
      }, 100) }
      r.onstop = () => {
        window.clearInterval(s.timer)
        stream.getTracks().forEach((t) => t.stop())
        const seconds = elapsed(s)
        const mime = type.split(';')[0]!
        void meter?.close().catch(() => {})
        if (s.cancel || seconds < 0.8 || !chunks.length) return
        const blob = new Blob(chunks, { type: mime })
        const done = (b: Blob) => onDone({ blob: b, mime, seconds, ...(levels.length ? { waveform: toBars(levels) } : {}) })
        // Chrome writes WebM with no length in it, so a saved or forwarded note shows none and seeks slowly:
        // the length is written in before it goes (fix-webm-duration, MIT, as Tinode does).
        if (mime === 'audio/webm') void import('fix-webm-duration').then(({ default: fix }) => fix(blob, seconds * 1000, { logger: false })).then(done, () => done(blob))
        else done(blob)
      }
      r.start(250)
      rec.current = s
      setSecs(0)
      setLive([])
      setPaused(false)
      setAtMax(false)
      tick(20)
      return true
    } catch (e) {
      // Told apart, as Sendbird does: a microphone turned off for the app, and none at all.
      origin.current = undefined
      window.clearTimeout(pressTimer.current)
      // Off for Chrome on the phone points at Chrome's app settings, as Continue's own refusal does (allow, above).
      if (!apple() && (e as { name?: string })?.name === 'NotAllowedError') setAsk(refusalOf(e) === 'system' ? 'system' : 'denied')
      else {
        setError(micProblem(e))
        window.setTimeout(() => setError(undefined), 4500)
      }
      setPhase('idle')
      return false
    }
  }
  function stop(cancel: boolean) {
    press.current++
    const s = rec.current
    rec.current = undefined
    if (s) {
      s.cancel = cancel
      if (s.r.state !== 'inactive') s.r.stop()
    }
    setPhase('idle')
    setDx(0)
    setDy(0)
    setPaused(false)
    setAtMax(false)
    setPreviewOn(false)
    setPreview((u) => (u && URL.revokeObjectURL(u), undefined))
  }
  /** Slid to cancel: thrown away, and the mic drops into the bin before the bar comes back. */
  function binIt() {
    stop(true)
    tick(20)
    setPhase('trash')
    window.setTimeout(() => setPhase((ph) => (ph === 'trash' ? 'idle' : ph)), 900)
  }
  /** Pauses a locked recording and makes what there is so far playable. */
  function pause() {
    const s = rec.current
    if (!s || s.r.state !== 'recording') return
    s.r.addEventListener('dataavailable', () => window.setTimeout(() => rec.current === s && setPreview((u) => (u && URL.revokeObjectURL(u), URL.createObjectURL(new Blob(s.chunks, { type: s.mime })))), 0), { once: true })
    try {
      s.r.requestData()
      s.r.pause()
    } catch {
      return
    }
    s.pausedAt = Date.now()
    setPaused(true)
    tick(10)
  }
  function resume() {
    const s = rec.current
    if (!s || s.r.state !== 'paused' || elapsed(s) >= MAX_SECONDS) return
    player.current?.pause()
    setPreviewOn(false)
    s.r.resume()
    s.pausedMs += Date.now() - s.pausedAt
    s.pausedAt = 0
    setPaused(false)
    tick(10)
  }

  const cancelling = dx < -60
  // Slide this far left to cancel, this far up to lock.
  const CANCEL_AT = 110
  const LOCK_AT = 70
  // A press records from the first touch, but shows nothing until it is held 350 ms or moved: a tap goes straight to
  // the locked bar and a hold to the held one, as WhatsApp keeps them apart on both phones (the owner, 2026-12-05: a tap
  // showed the held bar first).
  const pressTimer = useRef<number | undefined>(undefined)
  // Each press's own number, moved on as a recording stops or another press begins: a microphone that opens for a
  // press already over is closed again at once. (Slid to the bin before it was ready, one went on recording unseen,
  // the bin's own phase not counting as over, and the next held press sent it.)
  const press = useRef(0)
  const becomeHeld = () => {
    window.clearTimeout(pressTimer.current)
    if (phaseRef.current !== 'pressing' || !origin.current) return
    phaseRef.current = 'holding'
    setPhase('holding')
  }
  function micDown(e: React.PointerEvent<HTMLElement>) {
    e.currentTarget.setPointerCapture(e.pointerId)
    origin.current = { x: e.clientX, y: e.clientY, t: Date.now() }
    phaseRef.current = 'pressing'
    setPhase('pressing')
    window.clearTimeout(pressTimer.current)
    pressTimer.current = window.setTimeout(becomeHeld, 350)
    press.current++
    void start()
  }
  function micMove(e: React.PointerEvent) {
    const o = origin.current
    if (!o) return
    if (phaseRef.current === 'pressing' && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 8) becomeHeld()
    setDx(e.clientX - o.x)
    setDy(e.clientY - o.y)
    if (e.clientX - o.x < -CANCEL_AT) (origin.current = undefined, binIt())
    else if (e.clientY - o.y < -LOCK_AT) (origin.current = undefined, tick(20), setLockFlash(true), window.setTimeout(() => setLockFlash(false), 600), setPhase('locked'))
  }
  function micUp() {
    window.clearTimeout(pressTimer.current)
    const o = origin.current
    origin.current = undefined
    if (!o) return
    // A quick tap locks it, as on a computer: record until Send or Delete. The locked bar is drawn under the finger at
    // once, Send where the mic was, and the tap's own click would land on it and end the recording it just started (as
    // it did on Android): clicks on it are let through only from a moment later.
    if (Date.now() - o.t < 350) (lockedAt.current = Date.now(), setPhase('locked'))
    else stop(false)
  }
  function micCancel() {
    window.clearTimeout(pressTimer.current)
    origin.current = undefined
    if (phaseRef.current !== 'holding' && phaseRef.current !== 'pressing') return
    if (rec.current) (setPhase('locked'), pause())
    else stop(true)
  }
  return (
    <div className={cn('relative flex items-center gap-2', phase !== 'idle' && phase !== 'pressing' ? 'w-full' : '')} onClickCapture={(e) => Date.now() - lockedAt.current < 450 && (e.stopPropagation(), e.preventDefault())}>
      <Dialog open={!!ask} onOpenChange={(o) => !o && setAsk(undefined)}>
        {ask === 'denied' ? (
          <DialogContent
            title="The microphone is blocked"
            description={
              habits() === 'android'
                ? `To send voice notes, allow the microphone for Impulse in Chrome. Open Chrome, then ⋮ › Settings › Site settings › Microphone › ${location.host}, and choose Allow. Then tap the mic again.`
                : `To send voice notes, allow the microphone for ${location.host} in your browser. Click the icon at the left of the address bar, turn on Microphone, then click the mic again.`
            }
          >
            <Button size="lg" className="w-full" onClick={() => setAsk(undefined)}>
              OK
            </Button>
          </DialogContent>
        ) : ask === 'system' ? (
          <DialogContent title="The microphone is off for Chrome" description="Impulse records through Chrome, and this phone has the microphone turned off for Chrome. Open your phone’s Settings › Apps › Chrome › Permissions › Microphone, and choose Allow. Then tap the mic again.">
            <Button size="lg" className="w-full" onClick={() => setAsk(undefined)}>
              OK
            </Button>
          </DialogContent>
        ) : (
          <DialogContent title="Allow the microphone?" description="To send voice notes, Impulse needs your microphone. Your phone asks next, so tap Allow.">
            <div className="flex flex-col gap-2">
              <Button size="lg" className="w-full" onClick={() => void allow()}>
                Continue
              </Button>
              <Button size="lg" variant="outline" className="w-full" onClick={() => setAsk(undefined)}>
                Not now
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
      {preview ? <audio ref={player} src={preview} onPlay={() => (claimSound(player.current ?? undefined), setPreviewOn(true))} onPause={() => setPreviewOn(false)} onEnded={() => (setPreviewOn(false), setPreviewAt(0))} onTimeUpdate={(e) => setPreviewAt(e.currentTarget.currentTime)} /> : null}
      {phase === 'holding' && habits() === 'android' ? (
        // Android, held, as WhatsApp's (the owner's recording, 2026-12-05, measured): the field stays, white, with a red
        // mic blinking 23 in, the time at 48 in a soft grey, and "Slide to cancel" from 184, moving with the finger.
        <div className="relative flex h-12 flex-1 items-center rounded-[24px] bg-[var(--chat-field)]">
          <SymbolMic className={cn('ml-[12.2px] size-[22.5px] shrink-0 text-[var(--rec-red)]', cancelling ? '' : 'animate-[chat-blink_0.5s_ease-in-out_infinite_alternate]')} />
          <span className="ml-[13.3px] shrink-0 text-[20px] tabular-nums text-[var(--rec-hold-ink)]" aria-live="off">{clock(secs)}</span>
          <span className={cn('absolute left-[179px] top-1/2 flex -translate-y-1/2 items-center text-[16px] text-[var(--rec-hold-ink)]', cancelling ? 'text-[var(--rec-red)]' : '')} style={{ transform: `translateX(${Math.max(-120, Math.min(0, dx))}px)` }}>
            <ChevronLeft className="size-[14px]" strokeWidth={2} aria-hidden />
            <span className="ml-2">Slide to cancel</span>
          </span>
        </div>
      ) : phase === 'holding' && habits() === 'ios' ? (
        // iPhone, held, as WhatsApp's (the owner's recording, 2026-12-05, measured at 3x): no field, a red mic blinking 20
        // in, the time from 43, and "Slide to cancel" with its arrow after it from 130, moving with the finger.
        <div className="relative h-8 flex-1">
          <SymbolMic className={cn('absolute left-[-3.5px] top-1/2 size-[31px] -translate-y-1/2 text-[var(--rec-red)]', cancelling ? '' : 'animate-[chat-blink_0.5s_ease-in-out_infinite_alternate]')} />
          <span className="absolute left-[35.3px] top-1/2 -translate-y-1/2 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(secs)}</span>
          <span className={cn('absolute left-[122px] top-1/2 flex -translate-y-1/2 items-center gap-1 whitespace-nowrap text-[17px] text-[var(--chat-meta)]', cancelling ? 'text-[var(--rec-red)]' : '')} style={{ transform: `translateX(${Math.max(-110, Math.min(0, dx))}px)` }}>
            Slide to cancel <ChevronLeft className="size-[18px]" strokeWidth={1.75} aria-hidden />
          </span>
        </div>
      ) : phase === 'holding' ? (
        // Holding: WhatsApp's one row, the time and "Slide to cancel" moving with the finger.
        <div className="flex h-12 flex-1 items-center gap-3 px-2">
          <Mic className="size-5 shrink-0 animate-pulse text-bad" aria-hidden />
          <span className="tabular-nums text-[15px]" aria-live="off">{clock(secs)}</span>
          <span className={cn('ml-auto flex items-center gap-1 text-sm text-[var(--chat-meta)]', cancelling ? 'text-bad' : '')} style={{ transform: `translateX(${Math.max(-80, Math.min(0, dx))}px)` }}>
            <ChevronLeft className="size-4" aria-hidden /> Slide to cancel
          </span>
        </div>
      ) : phase === 'locked' && habits() === 'web' ? (
        // A computer, as WhatsApp Web (the owner's recording, 2026-12-05, measured at 2x): one row inside the bar, at its
        // right. Recording: the bin, a red dot, the time, the sound 187 wide coming in at the right, a red pause, Send.
        // Paused: the bin, play, what was recorded with a green dot to play it from, its length, a red mic to carry on,
        // Send. Send sits 6 from the bar's round end; each is placed as measured from there.
        <div className="relative flex h-[52px] w-full items-center justify-end">
          {atMax ? <div className="absolute bottom-full right-0 mb-2 rounded-md bg-[var(--chat-surface)] px-2 py-1 text-[12.5px] text-[var(--chat-meta)] shadow-[var(--chat-shadow)]">A voice note can be up to {MAX_SECONDS / 60} minutes. Send it, or delete it.</div> : null}
          <button type="button" onClick={() => stop(true)} className="chat-bar-btn flex size-10 shrink-0 items-center justify-center text-[var(--chat-ink)]" aria-label="Delete recording">
            <SymbolDelete className="size-6" />
          </button>
          {paused ? (
            <>
              <button type="button" disabled={!preview} onClick={() => (previewOn ? player.current?.pause() : void player.current?.play().catch(() => {}))} className="chat-bar-btn ml-[28.5px] flex size-10 shrink-0 items-center justify-center text-[var(--chat-ink)] disabled:opacity-40" aria-label={previewOn ? 'Pause playback' : 'Listen to the recording'}>
                {previewOn ? <span className="flex gap-[3px]" aria-hidden><span className="h-3 w-[3.5px] rounded-[1px] bg-current" /><span className="h-3 w-[3.5px] rounded-[1px] bg-current" /></span> : <SymbolPlay className="size-5" />}
              </button>
              {(() => {
                // What was recorded, squeezed to 27 bars over 114, played part brighter; a click plays from there.
                const all = rec.current?.levels ?? []
                const n = 27
                const bars = Array.from({ length: n }, (_, i) => { const a = Math.floor((i * all.length) / n), b = Math.max(a + 1, Math.floor(((i + 1) * all.length) / n)); return all.length ? Math.max(...all.slice(a, b)) : 0 })
                const at = secs ? Math.min(1, previewAt / secs) : 0
                const seek = (e: React.MouseEvent<HTMLDivElement>) => {
                  const box = e.currentTarget.getBoundingClientRect()
                  const p = Math.min(1, Math.max(0, (e.clientX - box.left - 6) / 114))
                  if (player.current && Number.isFinite(player.current.duration)) player.current.currentTime = p * player.current.duration
                  else setPreviewAt(p * secs)
                }
                return (
                  <div onClick={seek} className="relative ml-[13px] flex h-6 w-[127.5px] shrink-0 cursor-pointer items-center gap-[1.25px] pl-[6px]" role="slider" aria-label="Position in the recording" aria-valuemin={0} aria-valuemax={secs} aria-valuenow={Math.round(previewAt)}>
                    {bars.map((v, i) => <span key={i} className={cn('w-[3px] shrink-0 rounded-full', i / n < at ? 'bg-[var(--chat-rec-wave)]' : 'bg-[var(--chat-rec-wave-off)]')} style={{ height: `${Math.max(2, Math.round(v * 22))}px` }} />)}
                    <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--chat-caret,var(--chat-mic))]" style={{ left: 6 + at * 114 }} aria-hidden />
                  </div>
                )
              })()}
              <span className="ml-[13.5px] shrink-0 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(previewOn || previewAt ? previewAt : secs)}</span>
              <button type="button" disabled={atMax} onClick={resume} className="chat-bar-btn ml-[30.5px] flex size-10 shrink-0 items-center justify-center text-[var(--chat-rec)] disabled:opacity-30" aria-label="Carry on recording">
                <SymbolMic className="size-6" />
              </button>
            </>
          ) : (
            <>
              <span className="ml-[12.5px] size-2.5 shrink-0 animate-pulse rounded-full bg-[var(--chat-rec)]" aria-hidden />
              <span className="ml-[13px] shrink-0 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(secs)}</span>
              {/* The sound as it is being recorded, newest at the right: 3 wide every 4.25, from a dot up to 22 tall. */}
              <span className="ml-[15px] flex h-6 w-[187.5px] shrink-0 items-center justify-end gap-[1.25px] overflow-hidden" aria-hidden>
                {live.slice(-44).map((v, i) => <span key={i} className="w-[3px] shrink-0 rounded-full bg-[var(--chat-rec-wave)]" style={{ height: `${Math.max(2, Math.round(v * 22))}px` }} />)}
              </span>
              <button type="button" disabled={atMax} onClick={pause} className="chat-bar-btn ml-[14.5px] flex size-10 shrink-0 items-center justify-center text-[var(--chat-rec)] disabled:opacity-30" aria-label="Pause recording">
                <span className="flex gap-1" aria-hidden><span className="h-3.5 w-1 rounded-[1px] bg-current" /><span className="h-3.5 w-1 rounded-[1px] bg-current" /></span>
              </button>
            </>
          )}
          <button key="send" type="button" onClick={() => stop(false)} className="-mr-0.5 ml-2 flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] transition-[filter] hover:brightness-[1.08]" aria-label="Send voice note">
            <MaterialSend className="size-5 translate-x-px" />
          </button>
        </div>
      ) : phase === 'locked' && habits() === 'android' ? (
        // Android, as WhatsApp's (the owner's recording, 2026-12-05, measured at 2.625 px a dp): a white panel with round
        // top corners rises over the bar, the whole width. Above, the time and the sound coming in at the right (paused:
        // play, what was recorded with a green dot, its length); below, the bin in a pink circle, a wide Pause (paused: a
        // green Resume) and Send, each 52.
        <div className="relative -ml-2 -mr-2.5 w-[calc(100%+18px)] rounded-t-[28px] bg-[var(--rec-panel)] pb-[13px] shadow-[0_90px_0_var(--rec-panel)]">
          {lockFlash ? (
            <span className="pointer-events-none absolute bottom-full right-[7.4px] mb-14 flex size-[53.3px] items-center justify-center rounded-full bg-[var(--rec-panel)] text-[var(--chat-mic)] shadow-[0_1px_3px_rgb(0_0_0/0.18)]" style={{ animation: 'chat-lock-flash 600ms ease-out both' }} aria-hidden>
              <SymbolLock className="size-[22px]" />
            </span>
          ) : null}
          {atMax ? <div className="absolute bottom-full left-3 mb-2 rounded-md bg-[var(--chat-surface)] px-2 py-1 text-[12.5px] text-[var(--chat-meta)] shadow-[var(--chat-shadow)]">A voice note can be up to {MAX_SECONDS / 60} minutes. Send it, or delete it.</div> : null}
          <div className="flex h-[77.7px] items-center pt-[2.3px]">
            {paused ? (
              <>
                <button type="button" disabled={!preview} onClick={() => (previewOn ? player.current?.pause() : void player.current?.play().catch(() => {}))} className="ml-[20.4px] flex size-10 shrink-0 items-center justify-center text-[var(--chat-ink)] disabled:opacity-40" aria-label={previewOn ? 'Pause playback' : 'Listen to the recording'}>
                  {previewOn ? (
                    <span className="flex gap-[4.2px]" aria-hidden><span className="h-[17px] w-[5.3px] rounded-[1.5px] bg-current" /><span className="h-[17px] w-[5.3px] rounded-[1.5px] bg-current" /></span>
                  ) : (
                    <svg viewBox="0 0 16 17" className="h-[17px] w-[16.4px]" fill="currentColor" aria-hidden><path d="M1.2 1.9c0-1.2 1.3-1.9 2.3-1.3l11.4 6.6c1 .6 1 2 0 2.6L3.5 16.4c-1 .6-2.3-.1-2.3-1.3z" /></svg>
                  )}
                </button>
                {(() => {
                  // What was recorded across the width, played part darker; a tap plays from there.
                  const all = rec.current?.levels ?? []
                  const n = 60
                  const bars = Array.from({ length: n }, (_, i) => { const a = Math.floor((i * all.length) / n), b = Math.max(a + 1, Math.floor(((i + 1) * all.length) / n)); return all.length ? Math.max(...all.slice(a, b)) : 0 })
                  const at = secs ? Math.min(1, previewAt / secs) : 0
                  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
                    const box = e.currentTarget.getBoundingClientRect()
                    const p = Math.min(1, Math.max(0, (e.clientX - box.left - 5.35) / (box.width - 5.35)))
                    if (player.current && Number.isFinite(player.current.duration)) player.current.currentTime = p * player.current.duration
                    else setPreviewAt(p * secs)
                  }
                  return (
                    <div onClick={seek} className="relative ml-[8.2px] flex h-[30px] min-w-0 flex-1 items-center justify-between overflow-hidden pl-[5.35px]" role="slider" aria-label="Position in the recording" aria-valuemin={0} aria-valuemax={secs} aria-valuenow={Math.round(previewAt)}>
                      {bars.map((v, i) => <span key={i} className={cn('w-[3px] shrink-0 rounded-full', i / n < at ? 'bg-[var(--rec-wave-played)]' : 'bg-[var(--rec-wave-off)]')} style={{ height: `${Math.max(3, Math.round(v * 30))}px` }} />)}
                      <span className="absolute top-1/2 size-[10.7px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--chat-mic)]" style={{ left: `calc(5.35px + ${at} * (100% - 5.35px))` }} aria-hidden />
                    </div>
                  )
                })()}
                <span className="ml-4 mr-[13.3px] shrink-0 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(previewOn || previewAt ? previewAt : secs)}</span>
              </>
            ) : (
              <>
                <span className="ml-[23.6px] shrink-0 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(secs)}</span>
                {/* The sound as it is being recorded, newest at the right: 3 wide every 4.6, from a dot up to 30 tall. */}
                <span className="ml-4 mr-[24.8px] flex h-[30px] min-w-0 flex-1 items-center justify-end gap-[1.57px] overflow-hidden" aria-hidden>
                  {live.map((v, i) => <span key={i} className="w-[3px] shrink-0 rounded-full bg-[var(--rec-wave)]" style={{ height: `${Math.max(3, Math.round(v * 30))}px` }} />)}
                </span>
              </>
            )}
          </div>
          <div className="flex h-[52px] items-center gap-[8.4px] pl-[12.2px] pr-[16.4px]">
            <button ref={hapticTap} type="button" onClick={() => stop(true)} className="flex size-[52px] shrink-0 items-center justify-center rounded-full bg-[var(--rec-bin)] text-[var(--rec-red)]" aria-label="Delete recording">
              <SymbolDelete className="size-[27px]" />
            </button>
            <button type="button" disabled={atMax} onClick={() => (paused ? resume() : pause())} className={cn('flex h-[52px] min-w-0 flex-1 items-center justify-center rounded-full text-[14px] font-medium disabled:opacity-40', paused ? 'bg-[var(--rec-resume)] text-[var(--rec-resume-ink)]' : 'bg-[var(--rec-pill)] text-[var(--chat-ink)]')} aria-label={paused ? 'Carry on recording' : 'Pause recording'}>
              {paused ? <SymbolMicOutline className="size-[26px]" /> : <span className="flex gap-[2.7px]" aria-hidden><span className="h-[15.2px] w-[6.9px] rounded-[2px] border-2 border-current" /><span className="h-[15.2px] w-[6.9px] rounded-[2px] border-2 border-current" /></span>}
              <span className="ml-[14.5px]">{paused ? 'Resume' : 'Pause'}</span>
            </button>
            <button key="send" ref={hapticTap} type="button" onClick={() => stop(false)} className="flex size-[52px] shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)]" aria-label="Send voice note">
              {/* WhatsApp's arrow here is 19.8 by 16.8, larger than the bar's 48 Send's. */}
              <AndroidSend className="translate-x-[0.7px] scale-[1.16]" />
            </button>
          </div>
        </div>
      ) : phase === 'locked' && habits() === 'ios' ? (
        // iPhone, locked (a tap, or held and slid up), as WhatsApp's (the owner's recordings, measured at 3x): two rows,
        // their centres 52 apart, the lower 7 under the bar's own. Above, the time 19 in and the sound coming in 14 from
        // the right (paused: a white pill, outlined, with play, a green dot on what was recorded, and its length); below,
        // the bin 32 in, a red ring with its bars (paused: a red mic) in the screen's middle, and Send 14 from the right.
        <div className="relative flex w-full flex-col">
          {atMax ? <div className="absolute bottom-full left-2 mb-2 rounded-md bg-[var(--chat-surface)] px-2 py-1 text-[12.5px] text-[var(--chat-meta)] shadow-[var(--chat-shadow)]">A voice note can be up to {MAX_SECONDS / 60} minutes. Send it, or delete it.</div> : null}
          <div className="relative mb-[13px] h-[38px]">
            {paused ? (
              <div className="absolute inset-y-0 left-[9px] right-[10px] flex items-center rounded-full bg-[var(--rec-pill-ios)] ring-1 ring-inset ring-[var(--rec-pill-line-ios)]">
                <button type="button" disabled={!preview} onClick={() => (previewOn ? player.current?.pause() : void player.current?.play().catch(() => {}))} className="ml-[12px] flex size-8 shrink-0 items-center justify-center text-[var(--chat-ink)] disabled:opacity-40" aria-label={previewOn ? 'Pause playback' : 'Listen to the recording'}>
                  {previewOn ? (
                    <span className="flex gap-[3.5px]" aria-hidden><span className="h-[15px] w-[4.3px] rounded-[1px] bg-current" /><span className="h-[15px] w-[4.3px] rounded-[1px] bg-current" /></span>
                  ) : (
                    <svg viewBox="0 0 14 16" className="h-4 w-[14px]" fill="currentColor" aria-hidden><path d="M1 1.7C1 .6 2.2-.1 3.1.5l10 6.3c.9.5.9 1.8 0 2.4l-10 6.3c-.9.6-2.1-.1-2.1-1.2z" /></svg>
                  )}
                </button>
                {(() => {
                  const all = rec.current?.levels ?? []
                  const n = 52
                  const bars = Array.from({ length: n }, (_, i) => { const a = Math.floor((i * all.length) / n), b = Math.max(a + 1, Math.floor(((i + 1) * all.length) / n)); return all.length ? Math.max(...all.slice(a, b)) : 0 })
                  const at = secs ? Math.min(1, previewAt / secs) : 0
                  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
                    const box = e.currentTarget.getBoundingClientRect()
                    const p = Math.min(1, Math.max(0, (e.clientX - box.left - 6) / (box.width - 6)))
                    if (player.current && Number.isFinite(player.current.duration)) player.current.currentTime = p * player.current.duration
                    else setPreviewAt(p * secs)
                  }
                  return (
                    <div onClick={seek} className="relative ml-[4px] flex h-[26px] min-w-0 flex-1 items-center justify-between overflow-hidden pl-[6px]" role="slider" aria-label="Position in the recording" aria-valuemin={0} aria-valuemax={secs} aria-valuenow={Math.round(previewAt)}>
                      {bars.map((v, i) => <span key={i} className={cn('w-[2.5px] shrink-0 rounded-full', i / n < at ? 'bg-[var(--chat-ink)]' : 'bg-[var(--rec-wave-off-ios)]')} style={{ height: `${Math.max(2.5, Math.round(v * 26))}px` }} />)}
                      <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--chat-mic)]" style={{ left: `calc(6px + ${at} * (100% - 6px))` }} aria-hidden />
                    </div>
                  )
                })()}
                <span className="ml-[18px] mr-[12.7px] shrink-0 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(previewOn || previewAt ? previewAt : secs)}</span>
              </div>
            ) : (
              <>
                <span className="absolute left-[11.3px] top-1/2 -translate-y-1/2 text-[20px] tabular-nums text-[var(--chat-ink)]" aria-live="off">{clock(secs)}</span>
                {/* The sound as it is being recorded, newest at the right: 2.5 wide every 4.33, up to 26 tall. */}
                <span className="absolute inset-y-0 left-[90px] right-[4.7px] flex items-center justify-end gap-[1.83px] overflow-hidden" aria-hidden>
                  {live.map((v, i) => <span key={i} className="w-[2.5px] shrink-0 rounded-full bg-[var(--rec-wave-ios)]" style={{ height: `${Math.max(2.5, Math.round(v * 26))}px` }} />)}
                </span>
              </>
            )}
          </div>
          <div className="relative -mb-[11px] h-10">
            <button ref={hapticTap} type="button" onClick={() => stop(true)} className="absolute left-[3.8px] top-0 flex size-10 items-center justify-center text-[var(--chat-ink)]" aria-label="Delete recording">
              <Trash2 className="h-[28px] w-[26.7px]" strokeWidth={1.35} />
            </button>
            <button type="button" disabled={atMax} onClick={() => (paused ? resume() : pause())} className="absolute left-1/2 top-0 flex size-10 -translate-x-1/2 items-center justify-center text-[var(--rec-red)] disabled:opacity-30" aria-label={paused ? 'Carry on recording' : 'Pause recording'}>
              {paused ? (
                <SymbolMicOutline className="h-[26.3px] w-[26.3px]" />
              ) : (
                <span className="flex size-[27px] items-center justify-center gap-[3.3px] rounded-full border-2 border-current" aria-hidden><span className="h-[10px] w-[2.7px] rounded-[1px] bg-current" /><span className="h-[10px] w-[2.7px] rounded-[1px] bg-current" /></span>
              )}
            </button>
            <button key="send" ref={hapticTap} type="button" onClick={() => stop(false)} className="absolute right-[5px] top-0 flex size-10 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)]" aria-label="Send voice note">
              <IosSend />
            </button>
          </div>
        </div>
      ) : phase === 'locked' ? (
        // Locked: WhatsApp's two rows. Above, the time and the sound (paused: a player for what is recorded so
        // far); below, delete, pause or carry on, and send.
        <div className="flex w-full flex-col gap-1.5">
          {paused ? (
            // Paused, as WhatsApp shows it: a small player for what is recorded so far, in a pill.
            <div className="flex h-9 items-center gap-3 rounded-full bg-[var(--chat-field)] px-3">
              <button type="button" disabled={!preview} onClick={() => (previewOn ? player.current?.pause() : void player.current?.play().catch(() => {}))} className="flex size-6 shrink-0 items-center justify-center text-[var(--chat-ink)] disabled:opacity-40" aria-label={previewOn ? 'Pause playback' : 'Listen to the recording'}>
                {previewOn ? <Pause className="size-[18px] fill-current" /> : <Play className="size-[18px] fill-current" />}
              </button>
              <span className="relative h-[2px] flex-1 rounded-full bg-[var(--chat-meta)]/40" aria-hidden>
                <span className="absolute inset-y-0 left-0 rounded-full bg-[var(--chat-ink)]" style={{ width: `${secs ? Math.min(100, (previewAt / secs) * 100) : 0}%` }} />
                <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--chat-ink)]" style={{ left: `${secs ? Math.min(100, (previewAt / secs) * 100) : 0}%` }} />
              </span>
              <span className="tabular-nums text-[15px] text-[var(--chat-ink)]" aria-live="off">{clock(previewOn || previewAt ? previewAt : secs)}</span>
            </div>
          ) : (
            <div className="flex h-9 items-center gap-3 px-1">
              <span className="tabular-nums text-[17px] text-[var(--chat-ink)]" aria-live="off">{clock(secs)}</span>
              {/* The sound as it is being recorded, newest at the right, as WhatsApp draws it. */}
              <span className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden>
                {live.map((v, i) => <span key={i} className="w-[3px] shrink-0 rounded-full bg-[var(--chat-meta)]" style={{ height: `${Math.max(12, Math.round(v * 100))}%` }} />)}
              </span>
            </div>
          )}
          {atMax ? <div className="px-1 text-[12.5px] text-[var(--chat-meta)]">A voice note can be up to {MAX_SECONDS / 60} minutes. Send it, or delete it.</div> : null}
          <div className="flex items-center justify-between px-1">
            <button ref={hapticTap} type="button" onClick={() => stop(true)} className="flex size-11 items-center justify-center rounded-full text-[var(--chat-ink-soft)] active:bg-[var(--chat-press)]" aria-label="Delete recording">
              <Trash2 className="size-6" strokeWidth={1.75} />
            </button>
            <button type="button" disabled={atMax} onClick={() => (paused ? resume() : pause())} className="flex size-11 items-center justify-center rounded-full text-bad active:bg-[var(--chat-press)] disabled:opacity-30" aria-label={paused ? 'Carry on recording' : 'Pause recording'}>
              {paused ? <Mic className="size-6" /> : <span className="flex size-7 items-center justify-center rounded-full border-2 border-current"><Pause className="size-3.5 fill-current" /></span>}
            </button>
            <button key="send" ref={hapticTap} type="button" onClick={() => stop(false)} className={cn('flex shrink-0 items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)]', small ? 'size-9' : 'size-12')} aria-label="Send voice note">
              {habits() === 'ios' && small ? <IosSend /> : !small ? <AndroidSend /> : <MaterialSend className="size-5 translate-x-px" />}
            </button>
          </div>
        </div>
      ) : phase === 'trash' ? (
        // Slid away, as WhatsApp shows it: the red mic jumps, turns over and drops into a bin that rises to take
        // it and then goes away.
        <div className={cn('relative flex h-12 flex-1 items-center px-2', habits() === 'android' ? 'rounded-[24px] bg-[var(--chat-field)]' : '')} aria-label="Recording cancelled" role="status">
          <span className="absolute left-2 top-1/2 -mt-2.5 text-bad" style={{ animation: 'chat-mic-drop 760ms cubic-bezier(0.3, 0.7, 0.4, 1) both' }} aria-hidden>
            <Mic className="size-5" />
          </span>
          <span className="absolute left-2 top-1/2 -mt-3 text-[var(--chat-ink-soft)]" style={{ animation: 'chat-bin 900ms ease-in-out both' }} aria-hidden>
            <Trash2 className="size-6" strokeWidth={1.75} />
          </span>
        </div>
      ) : null}
      {phase === 'locked' || phase === 'trash' ? null : (
        <button
          key="mic"
          // A tap ticks on an iPhone through the switch laid over the mic (below), not a label of its own.
          ref={apple() ? undefined : hapticTap}
          type="button"
          disabled={disabled}
          // A click records until Send or Delete, as on WhatsApp Web; a phone holds to record.
          title={error ?? (habits() === 'web' ? 'Click to record a voice note' : 'Hold to record, release to send')}
          aria-label={phase === 'holding' ? 'Recording. Release to send' : 'Record voice note'}
          className={cn('relative flex shrink-0 touch-none select-none items-center justify-center rounded-full transition-transform disabled:opacity-50', small ? (habits() === 'web' ? 'chat-bar-btn size-9 text-[var(--chat-icon)]' : cn(habits() === 'ios' ? 'size-8' : 'size-9', 'bg-[var(--chat-mic)] text-[var(--chat-mic-ink)]')) : 'size-12 bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] shadow-[0_1px_3px_rgb(0_0_0/0.3)]', phase === 'holding' ? (habits() === 'android' ? 'bg-transparent shadow-none' : 'scale-125') : '')}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={micDown}
          onPointerMove={micMove}
          onPointerUp={micUp}
          // The phone took the touch away (a call, the app switched away): what was recorded is kept, paused, to
          // send or delete, as Signal keeps an interrupted recording as a draft.
          onPointerCancel={micCancel}
        >
          {phase === 'holding' && habits() === 'android' ? (
            <>
              {/* WhatsApp's lock capsule (the owner's recording): 53 wide, white, from 151 over the mic's centre down
                  behind it, its lock 21 from the top (opening near the lock point) and an arrow up at 87. */}
              <span className="pointer-events-none absolute left-1/2 top-[-127px] h-[151px] w-[53.3px] -translate-x-1/2 rounded-full bg-[var(--rec-panel)] text-[var(--rec-lock-ink)] shadow-[0_1px_3px_rgb(0_0_0/0.18)]" aria-hidden>
                {dy < -LOCK_AT * 0.6 ? <SymbolLockOpen className="absolute left-1/2 top-[10px] size-[22px] -translate-x-1/2" /> : <SymbolLock className="absolute left-1/2 top-[10px] size-[22px] -translate-x-1/2" />}
                <ChevronUp className={cn('absolute left-1/2 top-[80px] size-3 -translate-x-1/2 transition-opacity', dy < -20 ? 'opacity-0' : '')} strokeWidth={2.5} />
              </span>
              {/* The mic swollen to 91 round the same centre, following the finger up to the lock. */}
              <span className="pointer-events-none absolute inset-0 scale-[1.94] rounded-full bg-[var(--chat-mic)]" style={{ translate: `0 ${Math.max(-LOCK_AT, Math.min(0, dy))}px` }} aria-hidden />
            </>
          ) : phase === 'holding' ? (
            <span className={cn('absolute -top-14 left-1/2 flex -translate-x-1/2 items-center rounded-full bg-[var(--chat-surface)] p-2 text-[var(--chat-meta)] shadow transition-opacity', dy < -20 ? 'opacity-100' : 'opacity-70')} aria-hidden>
              <Lock className="size-4" />
            </span>
          ) : null}
          {small && habits() === 'ios' ? (
            <IosMic />
          ) : small && habits() === 'web' ? <SymbolMicOutline className="size-6" /> : small ? <Mic className="size-5" /> : <span className="relative" style={phase === 'holding' && habits() === 'android' ? { translate: `0 ${Math.max(-LOCK_AT, Math.min(0, dy))}px` } : undefined}><SymbolMic className="size-[24.2px]" /></span>}
        </button>
      )}
      {apple() && !disabled ? (
        // On an iPhone the mic's touches land on the phone's own switch, see-through, laid over it: a tap flips it
        // (a tick), a hold does not, and a slide to cancel or to lock turns it on (a tick), as the owner's test
        // page found (lib/haptics.ts slideSwitchPlace). It stays while the mic changes underneath, and lets touches
        // through once the recording is locked or thrown away.
        <input
          ref={micSwitch}
          data-mic-switch
          type="checkbox"
          tabIndex={-1}
          aria-hidden
          className="absolute right-0 m-0 touch-none select-none rounded-full opacity-[0.02]"
          // The mic's own size: 32 on an iPhone (WhatsApp's), 36 on a Mac, 44 on Android.
          style={{ width: micSize, height: micSize, top: `calc(50% - ${micSize / 2}px)`, pointerEvents: phase === 'idle' || phase === 'pressing' || phase === 'holding' ? 'auto' : 'none' }}
          onPointerDown={micDown}
          onPointerMove={micMove}
          onPointerUp={micUp}
          onPointerCancel={micCancel}
          onContextMenu={(e) => e.preventDefault()}
          onClick={(e) => e.stopPropagation()}
        />
      ) : null}
      {apple() && small && habits() === 'ios' && phase === 'holding' ? (
        // WhatsApp's capsule round the held mic on an iPhone (the owner's recording, measured at 3x): 40 wide, white, from
        // 84 over the mic's centre to 20 under it, an open lock 8 from its top and an arrow up 39 over the mic.
        <span aria-hidden className="pointer-events-none absolute right-[-4px] w-10 rounded-full bg-[var(--rec-capsule-ios)] shadow-[0_0_0_0.5px_rgb(0_0_0/0.08),0_1px_4px_rgb(0_0_0/0.08)]" style={{ top: `calc(50% - 84.3px)`, height: 104.3 }}>
          <svg viewBox="0 0 15 20" className="absolute left-1/2 top-2 h-5 w-[15px] -translate-x-1/2 text-[var(--rec-lock-ios)]" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden>
            <rect x="0.75" y="9" width="13.5" height="10.25" rx="2.25" />
            <path d="M3.6 9V5.4a3.9 3.9 0 0 1 7.6-1.3" strokeLinecap="round" />
          </svg>
          <svg viewBox="0 0 15 7.3" className="absolute left-1/2 h-[7.3px] w-[15px] -translate-x-1/2 text-[var(--rec-lock-ios)]" style={{ top: 84.3 - 39 - 3.65 }} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M1 6.4 7.5 1 14 6.4" />
          </svg>
        </span>
      ) : null}
      {apple() && !disabled && small && habits() === 'ios' && (phase === 'idle' || phase === 'pressing' || phase === 'holding') ? (
        // The switch above shows faintly even nearly see-through (a lighter band across the green, the owner's
        // screenshots). The mic is drawn again over it, letting every touch through to the switch beneath.
        <span aria-hidden className={cn('pointer-events-none absolute right-0 flex items-center justify-center rounded-full bg-[var(--chat-mic)] text-[var(--chat-mic-ink)] transition-opacity', phase === 'holding' ? 'opacity-40' : '')} style={{ width: micSize, height: micSize, top: `calc(50% - ${micSize / 2}px)` }}>
          <IosMic />
        </span>
      ) : null}
      {error ? (
        <span role="alert" className="pointer-events-none absolute -top-9 right-0 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-xs text-paper">
          {error}
        </span>
      ) : null}
    </div>
  )
}

/**
 * WhatsApp's mic on an iPhone, fitted to the owner's screenshots at 3x until the two differ only on their anti-aliased
 * edges (2026-12-04): a solid capsule 6.13 by 11.8 above the centre, a U 11.87 wide drawn 1.26 thick from just above
 * the centre, and a stand to 8.9 below it. Drawn about the button's centre, so it sits where WhatsApp's does.
 */
function IosMic() {
  return (
    <svg viewBox="-6 -9.3 12 18.6" width="12" height="18.6" aria-hidden>
      <rect x="-3.065" y="-8.63" width="6.13" height="11.8" rx="3.065" fill="currentColor" />
      <path d="M-5.305 -0.52A5.305 5.6 0 0 0 5.305 -0.52M0 5.08V8.275" fill="none" stroke="currentColor" strokeWidth="1.26" strokeLinecap="round" />
    </svg>
  )
}
