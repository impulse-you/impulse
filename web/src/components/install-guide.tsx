// A guided demo of adding Impulse to the home screen: a small drawn phone that plays through each tap, with
// the step in words beneath it. An iPhone has no install dialog a page can open, so showing exactly where
// to tap is the most a page can do; the steps follow the person's own browser.
//
// The phone is a drawing of our own (plain shapes in Impulse's ink and paper), not a picture of anyone's
// screens. It is decoration for someone who can see it: the same steps are read out as a list.
import { useEffect, useRef, useState, type ReactNode } from 'react'

export { AFTER_INSTALL, stepsFor } from '@/lib/install-steps'
import { swipeTurn } from '@/lib/install-steps'
import { BookOpen, Bookmark, ChevronLeft, ChevronRight, Copy, Ellipsis, EllipsisVertical, Link2, Menu, Plus, RotateCw, Settings, Share, Smartphone, SquarePlus, Star } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { GuideStep, Scene } from '@/lib/install-steps'

/** Marks the thing to tap: dark, with a ring that pulses outward. */
function Tap({ children, className, round }: { children: ReactNode; className?: string; round?: boolean }) {
  return (
    <span className={cn('relative inline-grid place-items-center bg-ink text-paper', round ? 'rounded-full' : 'rounded-md', className)}>
      <span className={cn('pointer-events-none absolute -inset-1 border-2 border-ink/60 animate-[tap-ring_1.4s_ease-out_infinite]', round ? 'rounded-full' : 'rounded-lg')} />
      {children}
    </span>
  )
}

const Bar = ({ className }: { className?: string }) => <span className={cn('block h-1.5 rounded-full bg-line', className)} />
/** The page behind it all: Impulse's name and a few lines. */
function PageBehind({ dim, under }: { dim?: boolean; under?: boolean }) {
  return (
    <div className={cn('absolute inset-0 px-4 transition-opacity', under ? 'pt-14' : 'pt-7', dim && 'opacity-40')}>
      <div className="font-serif text-[15px] leading-none">impulse</div>
      <div className="mt-4 space-y-2"><Bar className="w-3/4" /><Bar className="w-full" /><Bar className="w-2/3" /></div>
      <div className="mt-4 h-12 rounded-lg border border-line" />
      <div className="mt-2 h-12 rounded-lg border border-line" />
    </div>
  )
}
const Address = ({ className, children }: { className?: string; children?: ReactNode }) => (
  <div className={cn('flex h-6 items-center gap-1 rounded-full bg-mist px-2 text-[8px] text-ink-soft', className)}><span className="flex-1 truncate text-center">app.impulse.you</span>{children}</div>
)
const AppIcon = ({ className }: { className?: string }) => <img src="/brand/apple-touch-icon.png" alt="" className={cn('rounded-[22%] border border-line bg-white', className)} />
const SheetRow = ({ icon, children, on }: { icon: ReactNode; children: ReactNode; on?: boolean }) => (
  <div className={cn('relative flex h-7 items-center justify-between rounded-md px-2 text-[9px]', on ? 'bg-ink font-medium text-paper' : 'text-ink')}>
    {on ? <span className="pointer-events-none absolute -inset-1 rounded-lg border-2 border-ink/60 animate-[tap-ring_1.4s_ease-out_infinite]" /> : null}
    <span>{children}</span>
    <span className="[&_svg]:size-3">{icon}</span>
  </div>
)

function SceneView({ scene }: { scene: Scene }) {
  switch (scene) {
    case 'safari':
      return (
        <>
          <PageBehind />
          <div className="absolute inset-x-0 bottom-0 border-t border-line bg-paper px-2 pb-3 pt-1.5">
            <Address />
            <div className="mt-1.5 flex items-center justify-between px-1 text-ink-soft [&_svg]:size-3.5">
              <ChevronLeft /><ChevronRight /><Tap className="size-7"><Share /></Tap><BookOpen /><Copy />
            </div>
          </div>
        </>
      )
    case 'safari26':
    case 'safari26-menu':
      return (
        <>
          <PageBehind dim={scene === 'safari26-menu'} />
          {scene === 'safari26-menu' ? (
            <div className="absolute bottom-12 left-9 w-32 space-y-0.5 rounded-xl border border-line bg-paper p-1.5 shadow-lg animate-[rise_220ms_ease-out]">
              <SheetRow icon={<Share />} on>Share</SheetRow>
              <SheetRow icon={<Bookmark />}>Add Bookmark</SheetRow>
              <SheetRow icon={<BookOpen />}>Show Reader</SheetRow>
            </div>
          ) : null}
          <div className="absolute inset-x-2 bottom-3 flex items-center gap-1.5">
            <span className="grid size-7 place-items-center rounded-full bg-mist text-ink-soft [&_svg]:size-3.5"><ChevronLeft /></span>
            {/* The menu button sits inside the address bar, at its left end. */}
            <div className="flex h-7 flex-1 items-center gap-1 rounded-full bg-mist pl-1 pr-2 text-[8px] text-ink-soft">
              {scene === 'safari26' ? <Tap round className="size-5 [&_svg]:size-3"><Menu /></Tap> : <span className="grid size-5 place-items-center rounded-full bg-line text-ink [&_svg]:size-3"><Menu /></span>}
              <span className="flex-1 truncate text-center">app.impulse.you</span>
              <RotateCw className="size-3" />
            </div>
          </div>
        </>
      )
    case 'chrome':
      return (
        <>
          <PageBehind under />
          <div className="absolute inset-x-0 top-0 bg-paper px-2 pt-2">
            <Address className="h-7 pr-1"><Tap className="size-5 [&_svg]:size-3"><Share /></Tap></Address>
          </div>
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between border-t border-line bg-paper px-4 pb-3 pt-2 text-ink-soft [&_svg]:size-3.5">
            <ChevronLeft /><ChevronRight /><Plus /><Copy /><Ellipsis />
          </div>
        </>
      )
    case 'other':
      return (
        <>
          <PageBehind dim />
          <div className="absolute bottom-12 right-2 w-32 space-y-0.5 rounded-xl border border-line bg-paper p-1.5 shadow-lg animate-[rise_220ms_ease-out]">
            <SheetRow icon={<Share />} on>Share</SheetRow>
            <SheetRow icon={<Bookmark />}>Bookmarks</SheetRow>
            <SheetRow icon={<Settings />}>Settings</SheetRow>
          </div>
          <div className="absolute inset-x-0 bottom-0 flex items-center justify-between border-t border-line bg-paper px-4 pb-3 pt-2 text-ink-soft [&_svg]:size-3.5">
            <ChevronLeft /><ChevronRight /><Plus /><Copy /><span className="grid size-6 place-items-center rounded-full bg-mist text-ink"><Ellipsis /></span>
          </div>
        </>
      )
    case 'sheet':
      return (
        <>
          <PageBehind dim />
          <div className="absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-line bg-paper px-2.5 pb-3 pt-2 shadow-[0_-8px_24px_rgb(22_23_26/0.12)] animate-[rise_260ms_ease-out]">
            <div className="mx-auto mb-2 h-1 w-8 rounded-full bg-line" />
            <div className="flex items-center gap-2 px-1"><AppIcon className="size-6" /><div className="text-[9px] leading-tight"><div className="font-medium">Impulse</div><div className="text-ink-faint">app.impulse.you</div></div></div>
            <div className="my-2 flex gap-2 px-1">{[0, 1, 2, 3].map((k) => <span key={k} className="size-7 rounded-full bg-mist" />)}</div>
            <div className="space-y-0.5 rounded-lg bg-mist/60 p-1">
              <SheetRow icon={<Link2 />}>Copy</SheetRow>
              <SheetRow icon={<Bookmark />}>Add Bookmark</SheetRow>
              <SheetRow icon={<Star />}>Add to Favourites</SheetRow>
              <SheetRow icon={<SquarePlus />} on>Add to Home Screen</SheetRow>
            </div>
          </div>
        </>
      )
    case 'confirm':
    case 'confirm26':
      return (
        <>
          <PageBehind dim />
          <div className="absolute inset-x-0 bottom-0 top-10 rounded-t-2xl border-t border-line bg-paper px-2.5 pt-2 shadow-[0_-8px_24px_rgb(22_23_26/0.12)] animate-[rise_260ms_ease-out]">
            <div className="flex items-center justify-between text-[9px]">
              <span className="w-9 text-ink-soft">Cancel</span>
              <span className="min-w-0 flex-1 truncate text-center font-medium">Home Screen</span>
              <span className="flex w-9 justify-end"><Tap className="h-5 px-2 text-[9px] font-medium">Add</Tap></span>
            </div>
            <div className="mt-3 flex items-center gap-2 rounded-lg bg-mist/60 p-2">
              <AppIcon className="size-9" />
              <div className="min-w-0 flex-1 text-[9px] leading-tight"><div className="rounded border border-line bg-white px-1.5 py-1 font-medium">Impulse</div><div className="mt-1 truncate text-ink-faint">app.impulse.you</div></div>
            </div>
            {scene === 'confirm26' ? (
              <div className="mt-2 flex items-center justify-between rounded-lg bg-mist/60 px-2 py-1.5 text-[9px]">
                <span>Open as Web App</span>
                <span className="flex h-3.5 w-6 items-center justify-end rounded-full bg-ink px-0.5"><span className="size-2.5 rounded-full bg-paper" /></span>
              </div>
            ) : null}
          </div>
        </>
      )
    case 'android-bar':
    case 'android-menu':
      return (
        <>
          <PageBehind under dim={scene === 'android-menu'} />
          <div className="absolute inset-x-0 top-0 flex items-center gap-1.5 bg-paper px-2 pt-2">
            <Address className="h-7 flex-1" />
            <span className="grid size-5 place-items-center rounded border border-ink-soft text-[7px] text-ink-soft">1</span>
            {scene === 'android-bar' ? <Tap round className="size-7 [&_svg]:size-3.5"><EllipsisVertical /></Tap> : <span className="grid size-7 place-items-center text-ink-soft [&_svg]:size-3.5"><EllipsisVertical /></span>}
          </div>
          {scene === 'android-menu' ? (
            <div className="absolute right-2 top-10 w-36 space-y-0.5 rounded-xl border border-line bg-paper p-1.5 shadow-lg animate-[rise_220ms_ease-out]">
              <SheetRow icon={<Plus />}>New tab</SheetRow>
              <SheetRow icon={<Star />}>Bookmarks</SheetRow>
              <SheetRow icon={<Smartphone />} on>Add to Home screen</SheetRow>
              <SheetRow icon={<Settings />}>Settings</SheetRow>
            </div>
          ) : null}
        </>
      )
    case 'android-confirm':
      return (
        <>
          <PageBehind dim />
          <div className="absolute inset-x-3 top-1/2 -translate-y-1/2 rounded-2xl border border-line bg-paper p-3 shadow-lg animate-[rise_240ms_ease-out]">
            <div className="text-[10px] font-medium">Install app</div>
            <div className="mt-2 flex items-center gap-2"><AppIcon className="size-8" /><div className="text-[9px] leading-tight"><div className="font-medium">Impulse</div><div className="text-ink-faint">app.impulse.you</div></div></div>
            <div className="mt-3 flex items-center justify-end gap-3 text-[9px]"><span className="text-ink-soft">Cancel</span><Tap className="h-6 rounded-full px-3 font-medium">Install</Tap></div>
          </div>
        </>
      )
    case 'drawer':
      return (
        <div className="absolute inset-0 bg-paper px-3 pt-4">
          <div className="flex h-6 items-center rounded-full bg-mist px-2 text-[8px] text-ink-faint">Search apps</div>
          <div className="mt-3 grid grid-cols-4 gap-x-2 gap-y-3">
            {[0, 1, 2, 3, 4].map((k) => <span key={k} className="aspect-square rounded-[22%] bg-line" />)}
            <span className="flex flex-col items-center gap-1.5">
              <span className="relative block w-full">
                <span className="pointer-events-none absolute -inset-1 rounded-[26%] border-2 border-ink/60 animate-[tap-ring_1.4s_ease-out_infinite]" />
                <AppIcon className="aspect-square w-full" />
              </span>
              <span className="text-[7px] leading-none">Impulse</span>
            </span>
            {[0, 1, 2, 3, 4, 5].map((k) => <span key={k} className="aspect-square rounded-[22%] bg-line" />)}
          </div>
        </div>
      )
    case 'drag':
      return (
        <div className="absolute inset-0 bg-mist px-3 pt-8">
          <div className="grid grid-cols-4 gap-x-2 gap-y-3">
            {[0, 1, 2, 3, 4, 5].map((k) => <span key={k} className="aspect-square rounded-[22%] bg-line" />)}
            <span className="aspect-square rounded-[22%] border-2 border-dashed border-ink/40" />
            <span className="aspect-square rounded-[22%] bg-line" />
          </div>
          {/* The icon, held under a finger, travels up to the empty place. */}
          <span className="absolute left-[58%] top-[30%] block w-9 animate-[drag-in_1.8s_ease-in-out_infinite]">
            <AppIcon className="aspect-square w-full shadow-lg" />
            <span className="absolute -bottom-2 -right-2 size-4 rounded-full border-2 border-ink/60 bg-ink/15" />
          </span>
          <div className="absolute inset-x-3 bottom-3 grid grid-cols-4 gap-2 rounded-2xl bg-paper/70 p-2">{[0, 1, 2, 3].map((k) => <span key={k} className="aspect-square rounded-[22%] bg-line" />)}</div>
        </div>
      )
    case 'home':
      return (
        <div className="absolute inset-0 bg-mist px-3 pt-8">
          <div className="grid grid-cols-4 gap-x-2 gap-y-3">
            {[0, 1, 2, 3, 4, 5].map((k) => <span key={k} className="aspect-square rounded-[22%] bg-line" />)}
            <span className="flex flex-col items-center gap-1.5">
              <span className="relative block w-full">
                <span className="pointer-events-none absolute -inset-1 rounded-[26%] border-2 border-ink/60 animate-[tap-ring_1.4s_ease-out_infinite]" />
                <AppIcon className="aspect-square w-full animate-[icon-in_420ms_cubic-bezier(0.2,1.4,0.4,1)]" />
              </span>
              <span className="text-[7px] leading-none">Impulse</span>
            </span>
            <span className="aspect-square rounded-[22%] bg-line" />
          </div>
          <div className="absolute inset-x-3 bottom-3 grid grid-cols-4 gap-2 rounded-2xl bg-paper/70 p-2">{[0, 1, 2, 3].map((k) => <span key={k} className="aspect-square rounded-[22%] bg-line" />)}</div>
        </div>
      )
  }
}

const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function InstallGuide({ steps }: { steps: GuideStep[] }) {
  const [i, setI] = useState(0)
  // It plays by itself until the person takes over, and not at all for someone who asked for less motion.
  const [playing, setPlaying] = useState(() => !lessMotion())
  useEffect(() => {
    if (!playing) return
    const t = setInterval(() => setI((n) => (n + 1) % steps.length), 3400)
    return () => clearInterval(t)
  }, [playing, steps.length])
  const go = (n: number) => { setPlaying(false); setI(Math.max(0, Math.min(steps.length - 1, n))) }
  // A swipe across the demo turns the step, as it would in any carousel on a phone: left for the next one,
  // right for the one before. A mostly vertical drag is left alone, so the popup still scrolls.
  const from = useRef<{ x: number; y: number } | undefined>(undefined)
  const swipe = {
    onTouchStart: (e: React.TouchEvent) => { const t = e.touches[0]; from.current = t ? { x: t.clientX, y: t.clientY } : undefined },
    onTouchEnd: (e: React.TouchEvent) => {
      const t = e.changedTouches[0]
      const a = from.current
      from.current = undefined
      if (!t || !a) return
      const turn = swipeTurn(t.clientX - a.x, t.clientY - a.y)
      if (turn) go(i + turn)
    },
  }
  const step = steps[i]!
  const [before, after] = step.strong && step.text.includes(step.strong) ? step.text.split(step.strong, 2) : [step.text, '']
  return (
    <div onKeyDown={(e) => { if (e.key === 'ArrowRight') go(i + 1); else if (e.key === 'ArrowLeft') go(i - 1) }}>
      <div className="touch-pan-y" {...swipe}>
      <div className="mx-auto h-[19rem] w-[11.5rem] rounded-[1.75rem] border-[3px] border-ink/15 bg-white p-1 shadow-sm" aria-hidden>
        <div key={i} className="relative h-full overflow-hidden rounded-[1.4rem] bg-white animate-[fade-in_200ms_ease-out]">
          <SceneView scene={step.scene} />
        </div>
      </div>
      <p className="mt-4 min-h-[4.25rem] text-center text-[15px] leading-snug" aria-live="polite">
        <span className="block text-xs text-ink-faint">Step {i + 1} of {steps.length}</span>
        {step.strong && after !== undefined && step.text.includes(step.strong) ? <>{before}<strong className="font-semibold">{step.strong}</strong>{after}</> : step.text}
      </p>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => go(i - 1)}>Back</Button>
        <div className="flex items-center" role="group" aria-label="Steps">
          {steps.map((_, k) => (
            <button key={k} type="button" className="grid size-6 place-items-center" aria-label={`Step ${k + 1}`} aria-current={k === i ? 'step' : undefined} onClick={() => go(k)}>
              <span className={cn('block rounded-full transition-all', k === i ? 'h-2 w-4 bg-ink' : 'size-2 bg-line')} />
            </button>
          ))}
        </div>
        {i === steps.length - 1 ? <Button size="sm" variant="outline" onClick={() => go(0)}>Replay</Button> : <Button size="sm" onClick={() => go(i + 1)}>Next</Button>}
      </div>
      <ol className="sr-only">{steps.map((s, k) => <li key={k}>{s.text}</li>)}</ol>
    </div>
  )
}
