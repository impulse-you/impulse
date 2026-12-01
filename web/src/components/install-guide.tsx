// How to add Impulse to the home screen on an iPhone: a real screen recording of it being done, with the
// steps in words beneath it. An iPhone has no install dialog a page can open, so showing exactly where to
// tap is the most a page can do. The words follow the person's own browser; the recording is of Safari.
import { useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'

export { demoNote, stepsFor } from '@/lib/install-steps'
import { DEMO, type GuideStep } from '@/lib/install-steps'

const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function InstallGuide({ steps, note }: { steps: GuideStep[]; note?: string }) {
  const video = useRef<HTMLVideoElement>(null)
  // It plays by itself, round and round, except for someone who asked for less motion.
  const [auto] = useState(() => !lessMotion())
  const [playing, setPlaying] = useState(auto)
  const toggle = () => {
    const v = video.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }
  return (
    <div>
      {/* Muted and inline, so an iPhone plays it in place without asking. No player bar of the browser's own:
          it would sit on the bottom of the picture, which is where the first tap is. A tap pauses it. */}
      <video
        ref={video}
        className="mx-auto block h-auto max-h-[52dvh] w-auto max-w-full cursor-pointer rounded-3xl border border-line bg-white"
        src={DEMO.video}
        poster={DEMO.poster}
        width={DEMO.width}
        height={DEMO.height}
        autoPlay={auto}
        loop
        muted
        playsInline
        preload="metadata"
        aria-label="Screen recording: adding Impulse to the Home Screen on an iPhone"
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <div className="mt-2 flex justify-center">
        <button type="button" className="flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-ink-soft hover:bg-mist" onClick={toggle}>
          {playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />} {playing ? 'Pause' : 'Play'}
        </button>
      </div>
      {note ? <p className="mt-1 text-center text-xs leading-relaxed text-ink-faint">{note}</p> : null}
      <ol className="mt-3 space-y-2.5 text-[15px] leading-snug">
        {steps.map((s, k) => {
          const [before, after] = s.strong && s.text.includes(s.strong) ? s.text.split(s.strong, 2) : [s.text, undefined]
          return (
            <li key={k} className="flex gap-3">
              <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-mist text-xs font-medium text-ink-soft" aria-hidden>{k + 1}</span>
              <span>{after === undefined ? s.text : <>{before}<strong className="font-semibold">{s.strong}</strong>{after}</>}</span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
