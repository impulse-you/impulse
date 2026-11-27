// The owner's dashboard: adoption, active use, churn, retention and cost, from /api/admin/metrics.
// Charts are plain inline SVG: one blue for a single series, a light-to-dark blue ramp for retention.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

interface Metrics {
  asOf: string
  days: number
  people: { total: number; admitted: number; waitlist: number; deleted: number; newThisWeek: number }
  active: { day: number; week: number; month: number; stickiness: number | null }
  adoption: { rate: number | null; usedATask: number | null; connectedAnAccount: number | null }
  churn: { rate: number | null; activeBefore: number; lost: number }
  funnel: Array<{ step: string; people: number }>
  profileFinished: number | null
  daily: Array<{ day: string; active: number; signups: number; messages: number; tasks: number; usd: number }>
  cohorts: Array<{ cohort: string; size: number; weeks: number[] }>
  tasks: { started: number; done: number; failed: number; open: number; successRate: number | null }
  channels: Array<{ channel: string; people: number; messages: number }>
  spend: { usd: number; perActivePerson: number | null }
  proactive: { sent: number; answeredWithinADay: number | null }
  invites: { used: number }
}

const BLUE = '#2a78d6'
const GRID = '#e7e6e2'
const RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf'] // light to dark: low to high
const CHANNEL: Record<string, string> = { whatsapp: 'WhatsApp', imessage: 'iMessage', telegram: 'Telegram', sms: 'SMS', email: 'Email' }
const show = (v: number | null, unit = '%') => (v === null ? '—' : `${v}${unit}`)
const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

function Tile({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-4">
      <div className="text-xs text-ink-soft">{label}</div>
      <div className="mt-1 font-serif text-3xl leading-none">{value}</div>
      {note ? <div className="mt-2 text-xs text-ink-faint">{note}</div> : null}
    </div>
  )
}

function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white p-5">
      <h2 className="font-serif text-xl">{title}</h2>
      {note ? <p className="mt-1 text-sm text-ink-soft">{note}</p> : null}
      <div className="mt-4">{children}</div>
    </section>
  )
}

/** One value per day, as columns or a line. Hover a day for its figure. */
function Daily({ data, kind, unit = '', label }: { data: Array<{ day: string; v: number }>; kind: 'columns' | 'line'; unit?: string; label: string }) {
  const [hover, setHover] = useState<number | null>(null)
  const W = 460, H = 190, L = 34, R = 10, T = 12, B = 24
  const max = Math.max(1, ...data.map((d) => d.v))
  const top = max <= 4 ? max : Math.ceil(max / 4) * 4
  const slot = (W - L - R) / data.length
  const x = (i: number) => L + slot * (i + 0.5)
  const y = (v: number) => T + (H - T - B) * (1 - v / top)
  const ticks = [0, top / 2, top]
  const fmt = (v: number) => `${unit === '$' ? '$' : ''}${Number.isInteger(v) ? v : v.toFixed(2)}${unit && unit !== '$' ? unit : ''}`
  const bar = Math.min(24, Math.max(2, slot - 2))
  const h = hover === null ? undefined : data[hover]
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${label}, last ${data.length} days`} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={1} />
            <text x={L - 6} y={y(t) + 3} textAnchor="end" className="fill-ink-soft" fontSize={11}>{fmt(t)}</text>
          </g>
        ))}
        {kind === 'columns'
          ? data.map((d, i) => {
              const hgt = Math.max(0, y(0) - y(d.v))
              const r = Math.min(4, hgt)
              const x0 = x(i) - bar / 2
              // Rounded at the data end, square at the baseline.
              return hgt > 0 ? <path key={d.day} d={`M${x0},${y(0)} V${y(d.v) + r} Q${x0},${y(d.v)} ${x0 + r},${y(d.v)} H${x0 + bar - r} Q${x0 + bar},${y(d.v)} ${x0 + bar},${y(d.v) + r} V${y(0)} Z`} fill={BLUE} opacity={hover === null || hover === i ? 1 : 0.45} /> : null
            })
          : (
            <>
              <path d={data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(d.v)}`).join(' ')} fill="none" stroke={BLUE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {(hover !== null ? [hover] : [data.length - 1]).map((i) => <circle key={i} cx={x(i)} cy={y(data[i]!.v)} r={4} fill={BLUE} stroke="#fff" strokeWidth={2} />)}
            </>
          )}
        {hover !== null ? <line x1={x(hover)} x2={x(hover)} y1={T} y2={y(0)} stroke={GRID} strokeWidth={1} /> : null}
        {[0, Math.floor(data.length / 2), data.length - 1].map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'} className="fill-ink-soft" fontSize={11}>{shortDay(data[i]!.day)}</text>
        ))}
        {/* Hit areas wider than the marks. */}
        {data.map((d, i) => <rect key={d.day} x={L + slot * i} y={T} width={slot} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />)}
      </svg>
      <div className="mt-1 h-5 text-xs text-ink-soft">{h ? <><span className="font-medium text-ink">{fmt(h.v)}</span> on {shortDay(h.day)}</> : <>Latest: <span className="font-medium text-ink">{fmt(data.at(-1)?.v ?? 0)}</span></>}</div>
    </div>
  )
}

/** Each step as a bar against the first, with how many carried on from the step before. */
function Funnel({ steps }: { steps: Metrics['funnel'] }) {
  const first = Math.max(1, steps[0]?.people ?? 1)
  return (
    <ol className="space-y-2.5">
      {steps.map((s, i) => {
        const prev = i ? steps[i - 1]!.people : s.people
        return (
          <li key={s.step} className="grid grid-cols-[9.5rem_1fr_5.5rem] items-center gap-3 text-sm">
            <span className="text-ink-soft">{s.step}</span>
            <span className="block h-4 rounded-r" style={{ width: `${Math.max(s.people ? 1.5 : 0, (s.people / first) * 100)}%`, background: BLUE }} title={`${s.people} of ${first}`} />
            <span className="text-right tabular-nums"><span className="font-medium">{s.people}</span>{i ? <span className="text-ink-faint"> · {prev ? Math.round((s.people / prev) * 100) : 0}%</span> : null}</span>
          </li>
        )
      })}
    </ol>
  )
}

/** Sign-up week down the side, weeks since across: the share of each week's sign-ups who wrote that week. */
function Retention({ cohorts }: { cohorts: Metrics['cohorts'] }) {
  const span = Math.max(1, ...cohorts.map((c) => c.weeks.length))
  if (!cohorts.length) return <p className="text-sm text-ink-soft">No sign-ups in the last eight weeks yet.</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0.5 text-xs tabular-nums">
        <thead>
          <tr className="text-ink-faint">
            <th className="pb-1 text-left font-normal">Joined week of</th>
            <th className="pb-1 text-right font-normal">People</th>
            {Array.from({ length: span }, (_, w) => <th key={w} className="pb-1 text-center font-normal">{w === 0 ? 'Same week' : `+${w} wk`}</th>)}
          </tr>
        </thead>
        <tbody>
          {cohorts.map((c) => (
            <tr key={c.cohort}>
              <td className="pr-3 text-ink-soft">{shortDay(c.cohort)}</td>
              <td className="pr-2 text-right">{c.size}</td>
              {Array.from({ length: span }, (_, w) => {
                const v = c.weeks[w]
                if (v === undefined) return <td key={w} />
                const step = Math.min(RAMP.length - 1, Math.floor(v / (100 / RAMP.length)))
                return <td key={w} className={cn('rounded px-2 py-1.5 text-center', step >= 3 ? 'text-white' : 'text-ink')} style={{ background: v === 0 ? '#f4f3f0' : RAMP[step] }} title={`${v}% of ${c.size} wrote in week +${w}`}>{v}%</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Admin() {
  const [days, setDays] = useState(30)
  const m = useQuery({ queryKey: ['admin', days], queryFn: () => api<Metrics>(`/admin/metrics?days=${days}`), retry: false, refetchInterval: 60_000 })
  if (m.isError) return <p className="py-10 text-ink-soft">This page isn't available.</p>
  const d = m.data
  if (!d) return null
  const series = (k: 'active' | 'signups' | 'messages' | 'usd') => d.daily.map((r) => ({ day: r.day, v: r[k] }))
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl">Dashboard</h1>
          <p className="mt-1 text-sm text-ink-soft">Someone is counted as active on a day they wrote to their Impulse, not when they signed in. Updated {new Date(d.asOf).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
        </div>
        <div className="flex rounded-full border border-line bg-white p-0.5 text-sm" role="group" aria-label="Period">
          {[30, 90, 180].map((n) => (
            <button key={n} onClick={() => setDays(n)} className={cn('rounded-full px-3 py-1', days === n ? 'bg-ink text-paper' : 'text-ink-soft hover:text-ink')} aria-pressed={days === n}>{n} days</button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="People signed up" value={d.people.total} note={`${d.people.admitted} let in · ${d.people.waitlist} waiting · ${d.people.newThisWeek} new this week · ${show(d.profileFinished)} finished their profile`} />
        <Tile label="Active today / week / month" value={<>{d.active.day} <span className="text-ink-faint">/</span> {d.active.week} <span className="text-ink-faint">/</span> {d.active.month}</>} note={`Stickiness (today ÷ month): ${show(d.active.stickiness)}`} />
        <Tile label="Adoption" value={show(d.adoption.rate)} note={`of people let in have written · ${show(d.adoption.usedATask)} started a task · ${show(d.adoption.connectedAnAccount)} connected an account`} />
        <Tile label="Churn (30 days)" value={show(d.churn.rate)} note={d.churn.activeBefore ? `${d.churn.lost} of ${d.churn.activeBefore} active the month before wrote nothing this month` : 'Needs people active more than 30 days ago'} />
        <Tile label="Tasks" value={d.tasks.started} note={`${show(d.tasks.successRate)} finished · ${d.tasks.failed} failed · ${d.tasks.open} open`} />
        <Tile label="Messages it started" value={d.proactive.sent} note={`${show(d.proactive.answeredWithinADay)} answered within a day`} />
        <Tile label={`Model spend, ${d.days} days`} value={`$${d.spend.usd}`} note={d.spend.perActivePerson === null ? 'No active people yet' : `$${d.spend.perActivePerson} per person active this month`} />
        <Tile label="Invites used" value={d.invites.used} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Active people per day" note="People who wrote to their Impulse that day."><Daily data={series('active')} kind="line" label="Active people per day" /></Panel>
        <Panel title="Sign-ups per day"><Daily data={series('signups')} kind="columns" label="Sign-ups per day" /></Panel>
        <Panel title="Messages received per day"><Daily data={series('messages')} kind="columns" label="Messages received per day" /></Panel>
        <Panel title="Model spend per day"><Daily data={series('usd')} kind="columns" unit="$" label="Model spend per day" /></Panel>
      </div>

      <Panel title="From sign-up to real use" note="Everyone who ever signed up. Each step is part of the one before; the percentage is how many carried on."><Funnel steps={d.funnel} /></Panel>
      <Panel title="Retention by sign-up week" note="Of the people who joined in a week, the share who wrote to their Impulse in each week after."><Retention cohorts={d.cohorts} /></Panel>

      <Panel title="Channels" note={`Messages received in the last ${d.days} days.`}>
        {d.channels.length ? (
          <table className="w-full text-sm tabular-nums">
            <thead><tr className="text-left text-xs text-ink-faint"><th className="pb-1 font-normal">Channel</th><th className="pb-1 text-right font-normal">People</th><th className="pb-1 text-right font-normal">Messages</th></tr></thead>
            <tbody>{d.channels.map((c) => <tr key={c.channel} className="border-t border-line"><td className="py-1.5">{CHANNEL[c.channel] ?? c.channel}</td><td className="text-right">{c.people}</td><td className="text-right">{c.messages}</td></tr>)}</tbody>
          </table>
        ) : <p className="text-sm text-ink-soft">No messages yet.</p>}
      </Panel>

      <details className="rounded-2xl border border-line bg-white p-5 text-sm">
        <summary className="cursor-pointer font-medium">Daily figures as a table</summary>
        <table className="mt-3 w-full tabular-nums">
          <thead><tr className="text-left text-xs text-ink-faint"><th className="pb-1 font-normal">Day</th><th className="pb-1 text-right font-normal">Active</th><th className="pb-1 text-right font-normal">Sign-ups</th><th className="pb-1 text-right font-normal">Messages</th><th className="pb-1 text-right font-normal">Tasks</th><th className="pb-1 text-right font-normal">Spend</th></tr></thead>
          <tbody>{[...d.daily].reverse().map((r) => <tr key={r.day} className="border-t border-line"><td className="py-1">{shortDay(r.day)}</td><td className="text-right">{r.active}</td><td className="text-right">{r.signups}</td><td className="text-right">{r.messages}</td><td className="text-right">{r.tasks}</td><td className="text-right">${r.usd}</td></tr>)}</tbody>
        </table>
      </details>
    </div>
  )
}
