// The call screen, as WhatsApp's: full screen, Impulse's picture, "Calling…" then the time, and the round
// buttons at the bottom (speaker where the browser can choose, mute, and the red End). The sound goes through
// Impulse's own audio relay to the same voice every call uses.
import { useBackClose } from '@/lib/back'
import { callName } from '../../../shared/trusted.ts'
import { ENDED_SHOWN_MS, NOT_YET, callIsFor } from '../../../shared/call.ts'
import { useCheekProof } from '@/lib/cheek'
import { habits } from '@/lib/habits'
import { ImpulseAvatar } from '@/components/chat/wa-icons'
import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Ear, Hand, Mic, MicOff, PhoneOff, Volume2 } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { RATE, WORKLET, decode, encode, fromBase64, mediaMessage, socketUrl, startMessage, toBase64 } from '@/lib/call'
import { clock } from '@/lib/chat'
import { claimSound } from '@/components/chat/voice'
import { cn } from '@/lib/utils'
import { hapticTap, tick } from '@/lib/haptics'
import { useMe } from '@/components/shell'

type Phase = 'asking' | 'calling' | 'connected' | 'ended' | 'failed'

/** An iPhone's own habits for a call: the screen lock notice and staying awake (lib/habits.ts). */
const ios = () => habits() === 'ios'

/** Who is called: nobody named for the person's own Impulse, or a trusted person, for theirs (issue #359). */
export interface Callee { userId: string; name: string }

export function CallSheet({ onClose, to }: { onClose: () => void; to?: Callee }) {
  const who = callName(to)
  // Only the owner's phone reports what it lists (the server answers anyone else's report with a 404).
  const admin = !!useMe().data?.admin
  const diag = (body: object) => {
    if (admin) void fetch('/api/chat/diag', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true }).catch(() => {})
  }
  const [phase, setPhase] = useState<Phase>('asking')
  const [why, setWhy] = useState<string>()
  const [secs, setSecs] = useState(0)
  const [muted, setMuted] = useState(false)
  // The earpiece and the loudspeaker, when the phone lets the page choose (see `pickOutputs`); the call starts on the
  // earpiece, as a phone call does, and the Speaker button moves it between the two.
  // `sink`: the call's sound is moved by choosing its output (an iPhone). `mic`: by choosing the microphone, which on
  // Android moves the whole call (see `pickOutputs`).
  const [outputs, setOutputs] = useState<{ by: 'sink' | 'mic'; ear: string; speaker: string }>()
  const [loud, setLoud] = useState(false)
  const earpiece = !!outputs && !loud
  // On the earpiece the phone is at the ear: a web page cannot read the proximity sensor that turns WhatsApp's screen
  // off, so a few seconds into the call the screen goes dark, and a long press anywhere brings it back (the owner,
  // 2026-12-05, who asked for the words in big type). Until it is dark, and once it is back, its buttons answer only a
  // fingertip's quick tap, not the cheek (lib/cheek.ts).
  const [asleep, setAsleep] = useState(false)
  const [nudge, setNudge] = useState(0)
  // Minimised to the bar at the top, the call's screen is gone and the person is looking at the chat: nothing goes
  // dark meanwhile, and brought back, the screen is a new one, with the cheek's guard put on it afresh.
  const [small, setSmall] = useState(false)
  useEffect(() => {
    if (!earpiece || phase !== 'connected' || small) return void setAsleep(false)
    const t = window.setTimeout(() => setAsleep(true), 4000)
    return () => window.clearTimeout(t)
  }, [earpiece, phase, nudge, small])
  const sheet = useRef<HTMLDivElement>(null)
  useCheekProof(sheet, earpiece && phase === 'connected' && !small, diag)
  /*
   * A web page cannot ask for the earpiece by name; it can choose among the outputs the phone lists while the
   * microphone is on (setSinkId). WebKit plays a call on the iPhone's earpiece when the page has chosen the receiver,
   * and on the loudspeaker otherwise (AudioSessionIOS.mm, AVAudioSessionCaptureDeviceManager); Chrome on Android
   * lists its earpiece among the outputs too. So the outputs are read once the call's sound is playing: with an
   * earpiece and a loudspeaker among them, the call moves to the earpiece and the Speaker button is live; without,
   * nothing changes and the button stays as it was. The owner's phone sends what it lists to the server's log
   * (labels only), so what a phone offers can be seen.
   */
  const pickOutputs = async (audio: HTMLAudioElement) => {
    const sink = (audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId?.bind(audio)
    const outs = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((d) => d.kind === 'audiooutput')
    diag({ call: 'outputs', sink: !!sink, outs: outs.map((d) => d.label || '(no label)') })
    // Only a phone has an earpiece. A computer's outputs read "Speakers" and "Headphones", which would otherwise
    // move its call to the headphones and darken its screen as if at an ear.
    if (habits() === 'web') return
    // With headphones or a Bluetooth headset connected the call is already where the person wants it: it stays there.
    if (outs.some((d) => /airpods|bluetooth|headphone|headset|earphone|earbud|buds|wired|usb/i.test(d.label))) return
    const speaker = outs.find((d) => /speaker/i.test(d.label))
    const ear = outs.find((d) => d !== speaker && /receiver|earpiece|handset|iphone|(?<!head|ear)phone/i.test(d.label))
    if (!sink || !speaker || !ear) return void (habits() === 'android' && (await pickAndroidRoute()))
    try {
      await sink(ear.deviceId)
    } catch {
      return
    }
    setOutputs({ by: 'sink', ear: ear.deviceId, speaker: speaker.deviceId })
    setLoud(false)
  }
  /*
   * Chrome on Android lists only "default" among its speakers, so the above finds nothing there, and with no choice
   * made it puts a call on the loudspeaker (the owner's Galaxy Fold 7). But it lists the phone's call routes as its
   * microphones, "Speakerphone" and "Headset earpiece" (and "Wired headset", "Bluetooth headset", "USB audio"), and
   * opening one of them moves the whole call there, its sound too (Chromium's audio_manager_android.cc,
   * MakeLowLatencyInputStream: SetCommunicationDevice). So the call moves to the earpiece by opening that microphone,
   * and the Speaker button reopens the other. With headphones connected the call stays where Chrome put it.
   */
  const pickAndroidRoute = async (): Promise<boolean> => {
    const ins = (await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[])).filter((d) => d.kind === 'audioinput')
    diag({ call: 'routes', ins: ins.map((d) => d.label || '(no label)') })
    if (ins.some((d) => /^(wired headset|bluetooth headset|usb audio)/i.test(d.label))) return false
    const ear = ins.find((d) => /earpiece/i.test(d.label))
    const speaker = ins.find((d) => /speakerphone/i.test(d.label))
    if (!ear || !speaker || !(await openMic(ear.deviceId))) return false
    setOutputs({ by: 'mic', ear: ear.deviceId, speaker: speaker.deviceId })
    setLoud(false)
    return true
  }
  /** The call's microphone opened afresh on one route, the old one closed once the new one feeds the call. */
  const openMic = async (deviceId: string): Promise<boolean> => {
    const l = live.current
    if (!l?.ctx || !l.node) return false
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
    } catch {
      return false
    }
    if (live.current !== l) return (stream.getTracks().forEach((t) => t.stop()), false)
    const src = l.ctx.createMediaStreamSource(stream)
    src.connect(l.node)
    l.src?.disconnect()
    l.stream?.getTracks().forEach((t) => t.stop())
    l.stream = stream
    l.src = src
    return true
  }
  // A switch takes the phone a moment (on Android it reopens the microphone). The owner, 2026-12-05: with no sign of
  // the tap he pressed again, which switched it straight back. So the button turns at once, with a press and a tick,
  // a ring turns while the phone moves the call, the line under the name says where it is going and then where it is,
  // and taps in the meantime are let go.
  const [switching, setSwitching] = useState(false)
  const [route, setRoute] = useState<string>()
  const routeTimer = useRef<number | undefined>(undefined)
  const toggleLoud = async () => {
    const audio = live.current?.audio as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | undefined
    if (!outputs || !audio || switching) return
    const want = !loud
    window.clearTimeout(routeTimer.current)
    setSwitching(true)
    setLoud(want)
    tick()
    setRoute(want ? 'Switching to the loudspeaker…' : 'Switching to the earpiece…')
    let ok = false
    if (outputs.by === 'mic') ok = await openMic(want ? outputs.speaker : outputs.ear)
    else if (audio.setSinkId) {
      try {
        await audio.setSinkId(want ? outputs.speaker : outputs.ear)
        ok = true
      } catch {
        /* the phone kept the output it had */
      }
    }
    if (!ok) setLoud(!want)
    setRoute(ok ? (want ? 'On the loudspeaker' : 'On the earpiece') : "Couldn't switch. Try again")
    setSwitching(false)
    routeTimer.current = window.setTimeout(() => setRoute(undefined), 1800)
    // The phone stops the call's playback as it moves it: started again here, with the sound engine behind it.
    const l = live.current
    await l?.ctx?.resume().catch(() => {})
    await audio.play().catch(() => {})
    window.setTimeout(() => void l?.ctx?.resume().catch(() => {}), 300)
    window.setTimeout(() => {
      const track = l?.stream?.getAudioTracks()[0]
      diag({ call: 'switched', ok, to: want ? 'speaker' : 'ear', ctx: l?.ctx?.state, playing: !audio.paused, mic: track?.readyState, micMuted: track?.muted })
    }, 1200)
  }
  // Back shrinks a call to the bar at the top, as a phone's own call screen does; it never ends it.
  useBackClose(!small, () => setSmall(true))
  const live = useRef<{ ws?: WebSocket; ctx?: AudioContext; stream?: MediaStream; node?: AudioWorkletNode; src?: MediaStreamAudioSourceNode; audio?: HTMLAudioElement; lock?: { release(): Promise<void> }; timer?: number; hidden?: number; started?: number } | undefined>(undefined)
  const mutedRef = useRef(false)
  mutedRef.current = muted

  const end = (reason?: string) => {
    const l = live.current
    live.current = undefined
    if (!l) return
    try {
      l.ws?.readyState === WebSocket.OPEN && l.ws.send(JSON.stringify({ event: 'stop' }))
    } catch {
      /* closed */
    }
    l.ws?.close()
    l.stream?.getTracks().forEach((t) => t.stop())
    void l.ctx?.close().catch(() => {})
    l.audio?.pause()
    void l.lock?.release().catch(() => {})
    window.clearInterval(l.timer)
    window.clearTimeout(l.hidden)
    setPhase(reason ? 'failed' : 'ended')
    if (reason) setWhy(reason)
  }

  useEffect(() => {
    let cancelled = false
    const begin = async () => {
      const l: NonNullable<typeof live.current> = {}
      live.current = l
      try {
        // The microphone first, with the browser's echo and noise handling on.
        l.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
      } catch {
        return end(`Allow the microphone to call ${who}.`)
      }
      if (cancelled) return end()
      let id: string
      try {
        const made = await api<{ id: string; to?: string | null }>('/call', to ? { to: to.userId } : {})
        if (!callIsFor(to?.userId, made)) return end(NOT_YET)
        id = made.id
      } catch (e) {
        return end(e instanceof ApiError ? e.message : "Can't reach Impulse. Check your connection.")
      }
      if (cancelled || !live.current) return end()
      setPhase('calling')
      // One sound context at the phone's rate: the browser converts the microphone and the speaker to it.
      let ctx: AudioContext
      let node: AudioWorkletNode
      try {
        ctx = new AudioContext({ sampleRate: RATE, latencyHint: 'interactive' })
        l.ctx = ctx
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
        await ctx.audioWorklet.addModule(url)
        URL.revokeObjectURL(url)
        node = new AudioWorkletNode(ctx, 'impulse-call', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
      } catch {
        return end("This device can't make the call's sound. Try calling from another browser.")
      }
      l.node = node
      l.src = ctx.createMediaStreamSource(l.stream)
      l.src.connect(node)
      // Played through an audio element, so the browser's echo cancelling knows what is being played.
      const out = ctx.createMediaStreamDestination()
      node.connect(out)
      const audio = new Audio()
      audio.srcObject = out.stream
      audio.autoplay = true
      l.audio = audio
      claimSound(audio)
      void audio.play().catch(() => {})
      void pickOutputs(audio)
      void ctx.resume()
      // Moving the sound between the earpiece and the loudspeaker makes an iPhone pause the call's sound (its audio
      // session changes); a call's sound is started again at once, whatever paused it (the owner, 2026-12-04).
      ctx.onstatechange = () => {
        if (ctx.state !== 'running' && ctx.state !== 'closed' && live.current?.ctx === ctx) void ctx.resume().catch(() => {})
      }
      const ws = new WebSocket(socketUrl(location))
      l.ws = ws
      ws.onopen = () => ws.send(startMessage(id))
      ws.onmessage = (m) => {
        let ev: { event?: string; media?: { payload?: string } }
        try {
          ev = JSON.parse(String(m.data))
        } catch {
          return
        }
        if (ev.event === 'media' && ev.media?.payload) {
          if (!l.started) {
            l.started = Date.now()
            setPhase('connected')
            l.timer = window.setInterval(() => setSecs((Date.now() - l.started!) / 1000), 500)
          }
          node.port.postMessage(decode(fromBase64(ev.media.payload)))
        } else if (ev.event === 'clear') node.port.postMessage('clear')
      }
      node.port.onmessage = (e: MessageEvent<Float32Array>) => {
        if (ws.readyState !== WebSocket.OPEN) return
        const frame = mutedRef.current ? new Float32Array(e.data.length) : e.data
        ws.send(mediaMessage(toBase64(encode(frame))))
      }
      ws.onclose = () => {
        if (live.current) end(l.started ? undefined : 'The call could not be connected. Try again in a moment.')
      }
      // Keep the screen on: an iPhone pauses the sound of a web app whose screen locks.
      try {
        l.lock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen')
      } catch {
        /* not offered here */
      }
    }
    void begin()
    // An iPhone stops a web app's microphone when it is put away: end the call rather than leave Impulse
    // talking to silence. Elsewhere the call carries on.
    const vis = () => {
      const l = live.current
      if (!l || !ios()) return
      if (document.visibilityState === 'hidden') l.hidden = window.setTimeout(() => end(), 10_000)
      else window.clearTimeout(l.hidden)
    }
    document.addEventListener('visibilitychange', vis)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', vis)
      end()
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (phase === 'ended') {
      const t = window.setTimeout(onClose, ENDED_SHOWN_MS)
      return () => window.clearTimeout(t)
    }
  }, [phase, onClose])

  // Every call button shows the press at once: it sinks under the finger.
  const press = 'flex size-14 items-center justify-center rounded-full transition-[transform,background-color,filter] duration-150 active:scale-90'
  const status = phase === 'asking' ? 'Starting…' : phase === 'calling' ? 'Calling…' : phase === 'connected' ? clock(secs) : phase === 'ended' ? 'Call ended' : 'Call failed'

  if (small && (phase === 'calling' || phase === 'connected'))
    return (
      <button type="button" onClick={() => setSmall(false)} className="fixed inset-x-0 top-0 z-[70] flex items-center justify-center gap-2 bg-[var(--chat-mic)] transition-[filter] hover:brightness-[1.05] pb-1.5 pt-[max(0.375rem,var(--status-clear))] text-small font-medium text-[var(--chat-mic-ink)]">
        Tap to return to call · {status}
      </button>
    )

  return (
    <>
    {asleep ? <Asleep onWake={() => (setAsleep(false), setNudge((n) => n + 1))} log={diag} /> : null}
    <div ref={sheet} onPointerDown={() => setNudge((n) => n + 1)} role="dialog" aria-modal="true" aria-label={`Call with ${who}`} className="fixed inset-0 z-[70] flex flex-col items-center bg-gradient-to-b from-neutral-950 to-neutral-900 px-6 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(1rem,var(--status-clear))] text-white">
      <div className="flex w-full items-center justify-between">
        <button type="button" onClick={() => setSmall(true)} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Minimise call">
          <ChevronDown className="size-6" />
        </button>
        <span className="flex items-center gap-1.5 text-fine text-white/60">
          <svg viewBox="0 0 24 24" className="size-3.5" aria-hidden><path fill="currentColor" d="M12 1a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5zm-3 8V6a3 3 0 1 1 6 0v3z" /></svg>
          {who} voice call
        </span>
        <span className="size-10" />
      </div>
      <div className="mt-[12vh] flex flex-col items-center">
        {/* No colour of its own behind the mark: it showed round the mark's edge (the owner's screenshots, 2026-12-13). */}
        <span className={cn('relative size-32 overflow-hidden rounded-full', phase === 'calling' ? 'animate-pulse' : '')}>
          <ImpulseAvatar tone="dark" className="size-full" />
        </span>
        <h2 className="mt-5 text-center text-title font-medium">{who}</h2>
        <p className="mt-2 text-body tabular-nums text-white/70" aria-live="polite">{status}</p>
        <p className={cn('mt-1 h-5 text-small text-white/60 transition-opacity duration-200', route ? 'opacity-100' : 'opacity-0')} aria-live="polite">{route}</p>
        {why ? <p role="alert" className="mt-4 max-w-xs text-center text-small text-red-300">{why}</p> : null}
        {ios() && (phase === 'calling' || phase === 'connected') ? <p className="mt-6 max-w-xs text-center text-fine text-white/50">Keep Impulse open during the call. On an iPhone the call pauses if the screen locks or you switch apps.</p> : null}
      </div>
      <div className="mt-auto flex items-center gap-6 rounded-surface bg-white/10 px-6 py-4">
        {outputs ? (
          <button type="button" ref={hapticTap} onClick={() => void toggleLoud()} aria-pressed={loud} aria-busy={switching} aria-label="Speaker" title={loud ? 'On the loudspeaker. Tap for the earpiece' : 'On the earpiece. Tap for the loudspeaker'} className={cn(press, 'relative', loud ? 'bg-white text-neutral-950 hover:bg-white/90' : 'bg-white/10 hover:bg-white/15')}>
            {loud ? <Volume2 className="size-6" /> : <Ear className="size-6" />}
            {switching ? <span className="pointer-events-none absolute -inset-1 animate-spin rounded-full border-2 border-white/20 border-t-white" aria-hidden /> : null}
          </button>
        ) : (
          <button type="button" disabled aria-label="Speaker. It uses the phone's current output" title="The browser chooses the speaker" className="flex size-14 items-center justify-center rounded-full bg-white/10 text-white/50">
            <Volume2 className="size-6" />
          </button>
        )}
        <button type="button" ref={hapticTap} onClick={() => (tick(), setMuted((m) => !m))} aria-pressed={muted} aria-label={muted ? 'Unmute' : 'Mute'} className={cn(press, muted ? 'bg-white text-neutral-950 hover:bg-white/90' : 'bg-white/10 hover:bg-white/15')}>
          {muted ? <MicOff className="size-6" /> : <Mic className="size-6" />}
        </button>
        {phase === 'ended' || phase === 'failed' ? (
          <button type="button" onClick={onClose} aria-label="Close" className="flex size-14 items-center justify-center rounded-full bg-white/20 transition-colors hover:bg-white/25">
            <ChevronDown className="size-6" />
          </button>
        ) : (
          <button type="button" ref={hapticTap} onClick={() => (tick(), end())} aria-label="End call" className={cn(press, 'bg-[var(--color-danger)] hover:brightness-110')}>
            <PhoneOff className="size-6" />
          </button>
        )}
      </div>
    </div>
    </>
  )
}

/**
 * The call's screen gone dark while the phone is at the ear. A finger held still on it for a moment brings the
 * controls back; a cheek does not, as its touch is wide or it moves.
 *
 * On an iPhone the hold never woke it (the owner, 2026-12-05): the phone's own long-press (it selects the words on
 * the screen) took the touch back at about half a second, before the hold was done, and a fingertip pressed flat
 * reads wider than the 22 points once allowed. Its own gestures are now turned off here (no selecting, no callout,
 * the touch's default stopped), a fingertip may read up to 40, and each try is logged for the owner's phone.
 */
function Asleep({ onWake, log }: { onWake: () => void; log: (body: object) => void }) {
  const shade = useRef<HTMLDivElement>(null)
  const wake = useRef(onWake)
  wake.current = onWake
  const say = useRef(log)
  say.current = log
  useEffect(() => {
    const el = shade.current
    if (!el) return
    let hold: number | undefined
    let from: { x: number; y: number } | undefined
    const stop = () => (window.clearTimeout(hold), (hold = undefined))
    // Native, as React's own touch listeners are passive and cannot stop the phone's long-press.
    const start = (e: TouchEvent) => {
      e.preventDefault()
      stop()
      const t = e.touches[0] as (Touch & { radiusX?: number; radiusY?: number }) | undefined
      const wide = Math.max(t?.radiusX || 0, t?.radiusY || 0)
      say.current({ call: 'wake-try', fingers: e.touches.length, radius: Math.round(wide * 10) / 10 })
      if (!t || e.touches.length > 1 || wide > 40) return
      from = { x: t.clientX, y: t.clientY }
      hold = window.setTimeout(() => (say.current({ call: 'woken' }), wake.current()), 600)
    }
    const move = (e: TouchEvent) => {
      const t = e.touches[0]
      if (t && from && hold !== undefined && Math.hypot(t.clientX - from.x, t.clientY - from.y) > 16) stop()
    }
    const cancel = () => (hold !== undefined && say.current({ call: 'wake-cancelled' }), stop())
    el.addEventListener('touchstart', start, { passive: false })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('touchend', stop)
    el.addEventListener('touchcancel', cancel)
    return () => {
      stop()
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', stop)
      el.removeEventListener('touchcancel', cancel)
    }
  }, [])
  const mouse = useRef<number | undefined>(undefined)
  return (
    <div
      ref={shade}
      role="button"
      tabIndex={0}
      aria-label="Screen off at the ear. Long press anywhere to bring the screen back."
      className="fixed inset-0 z-[80] flex select-none flex-col items-center justify-center gap-4 bg-black px-10 text-center text-white/45 [-webkit-touch-callout:none] [-webkit-user-select:none] [touch-action:none]"
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onWake()}
      onContextMenu={(e) => e.preventDefault()}
      onMouseDown={() => (window.clearTimeout(mouse.current), (mouse.current = window.setTimeout(onWake, 600)))}
      onMouseUp={() => window.clearTimeout(mouse.current)}
    >
      {/* Big enough to read at a glance on lowering the phone (the owner, 2026-12-05), and dim, so the screen stays dark. */}
      <Hand className="size-10" strokeWidth={1.5} aria-hidden />
      <p className="text-heading font-medium leading-snug">Long press anywhere to bring the screen back</p>
    </div>
  )
}
