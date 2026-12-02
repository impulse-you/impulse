// Voice notes, as WhatsApp has them: a player with play, a bar to drag to any point, the length and a speed
// switch (1×, 1.5×, 2×); and a recorder that records while the mic is held, cancels on a slide left, and
// locks on a slide up (or a tap) so it can be finished hands-free.
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, Lock, Mic, Pause, Play, SendHorizontal, Trash2 } from 'lucide-react'
import { clock } from '@/lib/chat'
import { level, toBars } from '@/lib/waveform'
import { hapticTap, tick } from '@/lib/haptics'
import { playSound } from '@/lib/sounds'
import { cn } from '@/lib/utils'

/** Only one sound plays at a time: starting one stops the one before. */
let playing: HTMLAudioElement | undefined
export function claimSound(a: HTMLAudioElement | undefined) {
  if (playing && playing !== a) playing.pause()
  playing = a
}

/** A fixed pattern of bars, from the address, so a note looks the same every time it is drawn. */
function bars(seed: string, n = 36): number[] {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return Array.from({ length: n }, () => {
    h = Math.imul(h ^ (h >>> 13), 1597334677)
    return 0.25 + ((h >>> 0) % 1000) / 1333
  })
}

export function VoicePlayer({ src, mine, waveform, seconds }: { src: string; mine: boolean; waveform?: number[]; seconds?: number }) {
  const ref = useRef<HTMLAudioElement>(null)
  const [on, setOn] = useState(false)
  const [at, setAt] = useState(0)
  // A note recorded in the app comes with its length: some recordings do not say theirs until they have played.
  const [len, setLen] = useState(seconds ?? 0)
  const [played, setPlayed] = useState(false)
  const [rate, setRate] = useState(1)
  const [broken, setBroken] = useState(false)
  // The note's real shape when it was measured as it was recorded; a steady made-up one otherwise.
  const shape = useRef(waveform?.length ? waveform.map((v) => Math.max(0.12, v / 100)) : bars(src)).current
  useEffect(() => {
    const a = ref.current
    if (!a) return
    const t = () => setAt(a.currentTime)
    const m = () => Number.isFinite(a.duration) && setLen(a.duration)
    const end = () => {
      setOn(false)
      setAt(0)
      setPlayed(true)
      // As WhatsApp does, the voice note that follows straight after plays by itself.
      const own = a.closest('[id^="m-"]')
      const next = own?.nextElementSibling?.querySelector<HTMLAudioElement>('audio[data-voice]')
      if (next) window.setTimeout(() => (claimSound(next), void next.play().catch(() => {})), 250)
    }
    const play = () => setOn(true)
    const pause = () => setOn(false)
    const err = () => setBroken(true)
    a.addEventListener('timeupdate', t)
    a.addEventListener('loadedmetadata', m)
    a.addEventListener('durationchange', m)
    a.addEventListener('ended', end)
    a.addEventListener('play', play)
    a.addEventListener('pause', pause)
    a.addEventListener('error', err)
    return () => {
      a.removeEventListener('timeupdate', t)
      a.removeEventListener('loadedmetadata', m)
      a.removeEventListener('durationchange', m)
      a.removeEventListener('ended', end)
      a.removeEventListener('play', play)
      a.removeEventListener('pause', pause)
      a.removeEventListener('error', err)
    }
  }, [])
  const toggle = () => {
    const a = ref.current
    if (!a) return
    if (a.paused) {
      claimSound(a)
      a.playbackRate = rate
      void a.play().catch(() => setBroken(true))
    } else a.pause()
  }
  const seek = (fraction: number) => {
    const a = ref.current
    if (!a || !len) return
    a.currentTime = Math.max(0, Math.min(len, fraction * len))
    setAt(a.currentTime)
  }
  const dragged = useRef<{ x: number; moved: boolean } | undefined>(undefined)
  /** Where a touch on the shape lands; the first few percent mean the very start (Signal's rule). */
  const spot = (f: number) => (f < 0.04 ? 0 : f)
  const nextRate = () => {
    const r = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1
    setRate(r)
    if (ref.current) ref.current.playbackRate = r
  }
  const done = len ? at / len : 0
  if (broken) return <div className="py-1 text-[13px] italic text-[var(--wa-meta)]">This voice note can't be played on this device.</div>
  return (
    <div className="flex items-center gap-2 py-0.5" onClick={(e) => e.stopPropagation()}>
      {/* Its length is known from the message, so nothing is downloaded until it is played (one request less per note on a phone). */}
      <audio ref={ref} src={src} preload={seconds ? 'none' : 'metadata'} data-voice />
      <button type="button" onClick={toggle} className="flex size-9 shrink-0 items-center justify-center text-[var(--wa-meta)]" aria-label={on ? 'Pause voice note' : 'Play voice note'}>
        {on ? <Pause className="size-6 fill-current" /> : <Play className="size-6 fill-current" />}
      </button>
      <div className="min-w-0 flex-1">
        <div
          role="slider"
          tabIndex={0}
          aria-label="Position in voice note"
          aria-valuemin={0}
          aria-valuemax={Math.round(len)}
          aria-valuenow={Math.round(at)}
          className="relative flex h-7 cursor-pointer touch-none items-center gap-[2px]"
          onPointerDown={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            dragged.current = { x: e.clientX, moved: false }
            seek(spot((e.clientX - box.left) / box.width))
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
            const box = e.currentTarget.getBoundingClientRect()
            if (dragged.current && Math.abs(e.clientX - dragged.current.x) > 4) dragged.current.moved = true
            seek(spot((e.clientX - box.left) / box.width))
          }}
          onPointerUp={() => {
            // A tap on the shape (not a drag along it) also plays from there, as Signal does.
            const d = dragged.current
            dragged.current = undefined
            if (d && !d.moved && ref.current?.paused) toggle()
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') seek((at + 5) / (len || 1))
            if (e.key === 'ArrowLeft') seek((at - 5) / (len || 1))
          }}
        >
          {shape.map((h, i) => (
            <span key={i} className={cn('w-[3px] flex-1 rounded-full', i / shape.length < done ? (mine ? 'bg-[#4fb6a1]' : 'bg-[#34b7f1]') : 'bg-[#b3b9bd]')} style={{ height: `${Math.round(h * 100)}%` }} />
          ))}
          <span className={cn('absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full', mine ? 'bg-[#4fb6a1]' : 'bg-[#34b7f1]')} style={{ left: `${done * 100}%` }} />
        </div>
        <div className="flex items-center gap-1 text-[11px] text-[var(--wa-meta)]">
          <span className="tabular-nums">{clock(on || at ? at : len)}</span>
          {/* As WhatsApp marks a note: a small mic, green until it has been listened to, blue after. */}
          <Mic className={cn('size-3', played || mine ? 'text-[#34b7f1]' : 'text-[var(--wa-green)]')} aria-hidden />
        </div>
      </div>
      <button type="button" onClick={nextRate} className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold', on || rate !== 1 ? 'bg-black/30 text-white' : 'hidden')} aria-label={`Playback speed ${rate} times`}>
        {rate}×
      </button>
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
export function Recorder({ onDone, onState, disabled, small }: { onDone: (r: Recording) => void; onState: (recording: boolean) => void; disabled?: boolean; small?: boolean }) {
  const [phase, setPhase] = useState<'idle' | 'holding' | 'locked'>('idle')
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
  const [atMax, setAtMax] = useState(false)
  const player = useRef<HTMLAudioElement>(null)
  /** How long has been recorded, pauses left out. */
  const elapsed = (x: NonNullable<typeof rec.current>) => (Date.now() - x.start - x.pausedMs - (x.pausedAt ? Date.now() - x.pausedAt : 0)) / 1000
  const origin = useRef<{ x: number; y: number; t: number } | undefined>(undefined)

  useEffect(() => onState(phase !== 'idle'), [phase, onState])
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

  async function start(): Promise<boolean> {
    setError(undefined)
    const type = recordingType()
    if (!type || !navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't record voice notes.")
      setPhase('idle')
      return false
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      // Let go (or cancelled) before the microphone was ready: nothing to record.
      if (phaseRef.current === 'idle') {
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
          setLive(levels.slice(-30))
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
      playSound('rec-start')
      return true
    } catch (e) {
      // Told apart, as Sendbird does: a microphone turned off for the app, and none at all.
      const name = (e as { name?: string })?.name
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'The microphone is off for Impulse. Turn it on in your phone’s settings to record a voice note.' : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'No microphone was found on this device.' : 'The microphone could not be started. Try again.')
      window.setTimeout(() => setError(undefined), 4500)
      setPhase('idle')
      return false
    }
  }
  function stop(cancel: boolean) {
    const s = rec.current
    rec.current = undefined
    if (s) {
      s.cancel = cancel
      if (s.r.state !== 'inactive') s.r.stop()
      playSound(cancel ? 'rec-cancel' : 'rec-stop')
    }
    setPhase('idle')
    setDx(0)
    setDy(0)
    setPaused(false)
    setAtMax(false)
    setPreviewOn(false)
    setPreview((u) => (u && URL.revokeObjectURL(u), undefined))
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
  return (
    <div className={cn('relative flex items-center gap-2', phase !== 'idle' ? 'w-full' : '')}>
      {preview ? <audio ref={player} src={preview} onPlay={() => (claimSound(player.current ?? undefined), setPreviewOn(true))} onPause={() => setPreviewOn(false)} onEnded={() => setPreviewOn(false)} /> : null}
      {phase === 'holding' ? (
        // Holding: WhatsApp's one row, the time and "Slide to cancel" moving with the finger.
        <div className="flex h-12 flex-1 items-center gap-3 rounded-full bg-white px-4 shadow-sm">
          <span className="size-2.5 shrink-0 animate-pulse rounded-full bg-[#ea0038]" aria-hidden />
          <span className="tabular-nums text-[15px]" aria-live="off">{clock(secs)}</span>
          <span className={cn('ml-auto flex items-center gap-1 text-sm text-[var(--wa-meta)]', cancelling ? 'text-bad' : '')} style={{ transform: `translateX(${Math.max(-80, Math.min(0, dx))}px)` }}>
            <ChevronLeft className="size-4" aria-hidden /> Slide to cancel
          </span>
        </div>
      ) : phase === 'locked' ? (
        // Locked: WhatsApp's two rows. Above, the time and the sound (paused: a player for what is recorded so
        // far); below, delete, pause or carry on, and send.
        <div className="flex w-full flex-col gap-1.5">
          <div className="flex h-9 items-center gap-3 px-1">
            {paused ? (
              <button type="button" disabled={!preview} onClick={() => (previewOn ? player.current?.pause() : void player.current?.play().catch(() => {}))} className="-ml-1 flex size-8 shrink-0 items-center justify-center rounded-full text-[#54656f] disabled:opacity-40" aria-label={previewOn ? 'Pause playback' : 'Listen to the recording'}>
                {previewOn ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
              </button>
            ) : null}
            <span className="tabular-nums text-[17px] text-[#111b21]" aria-live="off">{clock(secs)}</span>
            {/* The sound as it is being recorded, newest at the right, as WhatsApp draws it. */}
            <span className="flex h-7 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden" aria-hidden>
              {live.map((v, i) => <span key={i} className={cn('w-[3px] shrink-0 rounded-full', paused ? 'bg-[#c4cdd3]' : 'bg-[#8696a0]')} style={{ height: `${Math.max(12, Math.round(v * 100))}%` }} />)}
            </span>
          </div>
          {atMax ? <div className="px-1 text-[12.5px] text-[var(--wa-meta)]">A voice note can be up to {MAX_SECONDS / 60} minutes. Send it, or delete it.</div> : null}
          <div className="flex items-center justify-between px-1">
            <button ref={hapticTap} type="button" onClick={() => stop(true)} className="flex size-11 items-center justify-center rounded-full text-[#54656f] active:bg-black/5" aria-label="Delete recording">
              <Trash2 className="size-6" strokeWidth={1.75} />
            </button>
            <button type="button" disabled={atMax} onClick={() => (paused ? resume() : pause())} className="flex size-11 items-center justify-center rounded-full text-[#ea0038] active:bg-black/5 disabled:opacity-30" aria-label={paused ? 'Carry on recording' : 'Pause recording'}>
              {paused ? <Mic className="size-6" /> : <span className="flex size-7 items-center justify-center rounded-full border-2 border-current"><Pause className="size-3.5 fill-current" /></span>}
            </button>
            <button key="send" ref={hapticTap} type="button" onClick={() => stop(false)} className={cn('flex shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white', small ? 'size-10' : 'size-12')} aria-label="Send voice note">
              <SendHorizontal className={small ? 'size-[18px]' : 'size-5'} />
            </button>
          </div>
        </div>
      ) : null}
      {phase === 'locked' ? null : (
        <button
          key="mic"
          // A tap (to lock) or the lift that sends a held note ticks on an iPhone; a tick at the start of a hold
          // is not possible there from a web app (lib/haptics.ts).
          ref={hapticTap}
          type="button"
          disabled={disabled}
          title={error ?? 'Hold to record, release to send'}
          aria-label={phase === 'holding' ? 'Recording: release to send' : 'Record voice note'}
          className={cn('relative flex shrink-0 touch-none select-none items-center justify-center rounded-full bg-[var(--wa-green)] text-white transition-transform disabled:opacity-50', small ? 'size-9' : 'size-12', phase === 'holding' ? 'scale-125' : '')}
          onContextMenu={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            origin.current = { x: e.clientX, y: e.clientY, t: Date.now() }
            phaseRef.current = 'holding'
            setPhase('holding')
            void start()
          }}
          onPointerMove={(e) => {
            const o = origin.current
            if (!o) return
            setDx(e.clientX - o.x)
            setDy(e.clientY - o.y)
            if (e.clientX - o.x < -110) (origin.current = undefined, stop(true))
            else if (e.clientY - o.y < -70) (origin.current = undefined, setPhase('locked'))
          }}
          onPointerUp={() => {
            const o = origin.current
            origin.current = undefined
            if (!o) return
            // A quick tap locks it, as on a computer: record until Send or Delete.
            if (Date.now() - o.t < 350) setPhase('locked')
            else stop(false)
          }}
          // The phone took the touch away (a call, the app switched away): what was recorded is kept, paused, to
          // send or delete, as Signal keeps an interrupted recording as a draft.
          onPointerCancel={() => {
            origin.current = undefined
            if (phaseRef.current !== 'holding') return
            if (rec.current) (setPhase('locked'), pause())
            else stop(true)
          }}
        >
          {phase === 'holding' ? (
            <span className={cn('absolute -top-14 left-1/2 flex -translate-x-1/2 items-center rounded-full bg-white p-2 text-[var(--wa-meta)] shadow transition-opacity', dy < -20 ? 'opacity-100' : 'opacity-70')} aria-hidden>
              <Lock className="size-4" />
            </span>
          ) : null}
          <Mic className={small ? 'size-5' : 'size-6'} />
        </button>
      )}
      {error ? (
        <span role="alert" className="pointer-events-none absolute -top-9 right-0 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-xs text-paper">
          {error}
        </span>
      ) : null}
    </div>
  )
}
