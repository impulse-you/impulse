// The design system on one page, for the owner (issue #394): every scale of shared/tokens.ts and the parts made from
// them, in the theme being shown. It is loaded only when opened, like the dashboard, and docs/design.md says what each
// value is for. Everything here is drawn from the scales themselves, so the page is also their first check.
import { useState } from 'react'
import { DARK, ELEVATION, LIGHT, MOTION, RADIUS, SPACE, TYPE, type Palette, type TypeName } from '../../../shared/tokens.ts'
import { useMe } from '@/components/shell'
import { Button } from '@/components/ui/button'
import { Card, Row, Section, Tag } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/misc'
import { useTitle } from '@/lib/page'
import { cn } from '@/lib/utils'

/** The scale's own classes, written whole so Tailwind finds them. */
const TEXT: Record<TypeName, string> = { title: 'text-title', heading: 'text-heading', body: 'text-body', medium: 'text-medium', small: 'text-small', fine: 'text-fine' }
const CORNER: Record<keyof typeof RADIUS, string> = { round: 'rounded-round', surface: 'rounded-surface', card: 'rounded-card', small: 'rounded-small' }
const RAISE: Record<keyof typeof ELEVATION, string> = { flat: 'elevation-flat', floating: 'elevation-floating', overlay: 'elevation-overlay' }
const SPEED = { quick: 'motion-quick', base: 'motion-base', slow: 'motion-slow' } as const
const CURVE = { standard: 'ease-standard', enter: 'ease-enter', exit: 'ease-exit' } as const

const USE: Record<string, string> = {
  round: 'Buttons, chips, fields and avatars',
  surface: 'A message, a menu, a sheet, a dialog and the composer',
  card: 'A card or a row inside a surface',
  small: 'A thumbnail, a tag or a file’s icon',
  flat: 'Cards and fields on the paper',
  floating: 'A menu, a popover and the reply strip',
  overlay: 'A sheet or a dialog',
}

function Swatches({ name, p }: { name: string; p: Palette }) {
  return (
    <div>
      <h3 className="text-medium">{name}</h3>
      <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
        {Object.entries(p).map(([k, hex]) => (
          <div key={k} className="overflow-hidden rounded-card elevation-flat">
            <div className="h-12" style={{ background: hex }} />
            <div className="bg-surface px-2 py-2">
              <div className="text-fine font-medium">{k}</div>
              <div className="text-fine text-ink-soft">{hex}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Design() {
  useTitle('Design')
  const me = useMe()
  const [moved, setMoved] = useState(false)
  const [on, setOn] = useState(true)
  if (me.isLoading) return null
  if (!me.data?.admin) return <p className="py-6 text-small text-ink-soft">This page isn’t available.</p>
  return (
    <div className="space-y-10 pb-12">
      <header>
        <h1 className="font-serif text-title">Design</h1>
        <p className="mt-2 max-w-2xl text-small text-ink-soft">
          Every scale Impulse is drawn from, on the web and in the app, in the theme you are seeing. A new screen takes its values
          from here. When one is missing, it is added to the scale rather than typed in place.
        </p>
      </header>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Colour</h2>
        <Swatches name="Light" p={LIGHT} />
        <Swatches name="Dark" p={DARK} />
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Type</h2>
        <Card className="divide-y divide-line/70">
          {(Object.keys(TYPE) as TypeName[]).map((k) => (
            <div key={k} className="flex items-baseline justify-between gap-4 px-4 py-3">
              <span className={cn(TEXT[k], TYPE[k].family === 'serif' && 'font-serif')}>Book a table for Friday</span>
              <span className="shrink-0 text-fine text-ink-soft">
                {k}, {TYPE[k].size} on {TYPE[k].line}
                {TYPE[k].weight === 500 ? ', medium' : ''}
              </span>
            </div>
          ))}
        </Card>
        <p className="text-fine text-ink-soft">A message’s own words are 17 on an iPhone and 16 elsewhere, as each phone’s own chat apps are.</p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Corners</h2>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {(Object.keys(RADIUS) as Array<keyof typeof RADIUS>).map((k) => (
            <div key={k}>
              <div className={cn('h-20 bg-mist', CORNER[k])} />
              <div className="mt-2 text-small font-medium">
                {k}, {RADIUS[k] >= 9999 ? 'fully round' : RADIUS[k]}
              </div>
              <div className="text-fine text-ink-soft">{USE[k]}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Spacing</h2>
        <Card className="space-y-2 p-4">
          {SPACE.filter((s) => s > 0).map((s) => (
            <div key={s} className="flex items-center gap-3">
              <span className="w-8 shrink-0 text-right text-fine text-ink-soft">{s}</span>
              <span className="h-3 rounded-round bg-ink" style={{ width: s * 4 }} />
            </div>
          ))}
        </Card>
        <p className="text-fine text-ink-soft">Steps of 4, with 2 for a hairline nudge. Each bar is four times its step, so the steps can be told apart.</p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Elevation</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          {(Object.keys(ELEVATION) as Array<keyof typeof ELEVATION>).map((k) => (
            <div key={k} className={cn('rounded-surface bg-surface p-4', RAISE[k])}>
              <div className="text-medium">{k}</div>
              <div className="text-fine text-ink-soft">{USE[k]}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Motion</h2>
        <Card className="space-y-3 p-4">
          {(['quick', 'base', 'slow'] as const).map((k) => (
            <div key={k} className="flex items-center gap-3">
              <span className="w-24 shrink-0 text-fine text-ink-soft">
                {k}, {MOTION[k]} ms
              </span>
              <span className="relative h-3 flex-1">
                <span className={cn('absolute top-0 left-0 size-3 rounded-round bg-ink transition-transform motion-reduce:transition-none', SPEED[k], CURVE.standard, moved && 'translate-x-40')} />
              </span>
            </div>
          ))}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" variant="outline" onClick={() => setMoved((m) => !m)}>
              Move them
            </Button>
            {(Object.keys(CURVE) as Array<keyof typeof CURVE>).map((k) => (
              <Tag key={k}>
                {k} {MOTION[k]}
              </Tag>
            ))}
          </div>
        </Card>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-heading">Parts</h2>
        <div className="flex flex-wrap items-center gap-2">
          <Button>Send it</Button>
          <Button variant="outline">Not now</Button>
          <Button variant="ghost">Edit</Button>
          <Button variant="danger">Delete</Button>
          <Tag>Saved</Tag>
        </div>
        <Input placeholder="Search your vault" aria-label="A field" />
        <Section title="A card of rows" description="Settings and the vault are made of these.">
          <Row title="Read my email" detail="Impulse reads new mail as it arrives.">
            <Switch checked={on} onCheckedChange={setOn} aria-label="Read my email" />
          </Row>
          <Row title="Daily summary" detail="Every morning at 8." />
        </Section>
        <div className="chat space-y-1 rounded-surface bg-paper p-4 elevation-flat">
          <div className="w-fit max-w-xs rounded-[var(--br)] bg-[var(--chat-in)] px-[var(--bx)] py-[var(--by)] text-body text-[var(--chat-in-ink)]">Your table for four is booked for Friday at 8.</div>
          <div className="ml-auto w-fit max-w-xs rounded-[var(--br)] bg-[var(--chat-out)] px-[var(--bx)] py-[var(--by)] text-body text-[var(--chat-out-ink)]">Thank you</div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-surface bg-surface p-2 elevation-floating" role="presentation">
            {['Reply', 'Copy', 'Forward'].map((w) => (
              <div key={w} className="rounded-card px-3 py-2 text-small hover:bg-mist">
                {w}
              </div>
            ))}
          </div>
          <div className="rounded-t-surface bg-surface p-4 elevation-overlay">
            <div className="mx-auto h-1 w-10 rounded-round bg-line" />
            <div className="mt-3 text-medium">A sheet</div>
            <div className="text-small text-ink-soft">It rises from the foot of the screen on a phone.</div>
          </div>
        </div>
      </section>
    </div>
  )
}
