// How to add Impulse to the home screen on an iPhone: a real screen recording of it being done, slowed down,
// with each tap ringed before it happens, and the steps in words beneath it. An iPhone has no install dialog a
// page can open, so showing exactly where to tap is the most a page can do. The words follow the person's own
// browser; the recording is of Safari. The step being shown is marked in the list, and a tap on a step goes to it.
import { useRef, useState } from 'react'
import { Pause, Play } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { Browser } from '@/lib/install'

export { demoNote, stepsFor } from '@/lib/install-steps'
import { DEMO, demoNote, listStepFor, stepsFor, videoStepAt } from '@/lib/install-steps'
import demoVideo from '@/assets/install/iphone.mp4'
import demoPoster from '@/assets/install/iphone.jpg'

const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function InstallGuide({ browser }: { browser: Browser }) {
  const steps = stepsFor(browser)
  const note = demoNote(browser)
  const video = useRef<HTMLVideoElement>(null)
  // It plays by itself, round and round, except for someone who asked for less motion.
  const [auto] = useState(() => !lessMotion())
  const [playing, setPlaying] = useState(auto)
  const [at, setAt] = useState(0)
  const toggle = () => {
    const v = video.current
    if (!v) return
    if (v.paused) void v.play().catch(() => {})
    else v.pause()
  }
  /** Goes to where a step of the list starts in the recording, and plays from there. */
  const goTo = (listStep: number) => {
    const v = video.current
    if (!v) return
    const k = DEMO.steps.findIndex((_, i) => listStepFor(browser, i) === listStep)
    v.currentTime = DEMO.steps[Math.max(0, k)] ?? 0
    void v.play().catch(() => {})
  }
  const current = listStepFor(browser, at)
  return (
    <div>
      {/* Muted and inline, so an iPhone plays it in place without asking. No player bar of the browser's own:
          it would sit on the bottom of the picture, which is where the first tap is. A tap pauses it. */}
      <video
        ref={video}
        className="mx-auto block h-auto max-h-[52dvh] w-auto max-w-full cursor-pointer rounded-surface border border-line bg-surface"
        src={demoVideo}
        poster={demoPoster}
        width={DEMO.width}
        height={DEMO.height}
        autoPlay={auto}
        loop
        muted
        playsInline
        preload="metadata"
        aria-label="Screen recording of adding Impulse to the Home Screen on an iPhone"
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setAt(videoStepAt(e.currentTarget.currentTime))}
      />
      <div className="mt-2 flex justify-center">
        <button type="button" className="flex min-h-9 items-center gap-1.5 rounded-full px-3 text-fine font-medium text-ink-soft hover:bg-mist" onClick={toggle}>
          {playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />} {playing ? 'Pause' : 'Play'}
        </button>
      </div>
      {note ? <p className="mt-1 text-center text-fine leading-relaxed text-ink-faint">{note}</p> : null}
      <ol className="mt-3 space-y-1 text-body leading-snug">
        {steps.map((s, k) => {
          const [before, after] = s.strong && s.text.includes(s.strong) ? s.text.split(s.strong, 2) : [s.text, undefined]
          const on = k === current
          return (
            <li key={k}>
              <button type="button" aria-current={on ? 'step' : undefined} className={cn('flex w-full gap-3 rounded-card px-2 py-1.5 text-left transition-colors', on ? 'bg-mist text-ink' : 'text-ink-soft')} onClick={() => goTo(k)}>
                <span className={cn('mt-px grid size-5 shrink-0 place-items-center rounded-full text-fine font-medium', on ? 'bg-ink text-paper' : 'bg-mist text-ink-soft')} aria-hidden>{k + 1}</span>
                <span>{after === undefined ? s.text : <>{before}<strong className="font-semibold">{s.strong}</strong>{after}</>}</span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
