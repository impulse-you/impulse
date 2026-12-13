// The owner's dashboard: adoption, active use, churn, retention and cost, from /api/admin/metrics.
// Charts are plain inline SVG: one blue for a single series, a light-to-dark blue ramp for retention.
import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { PageSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'

interface Metrics {
  asOf: string
  days: number
  capacity: Array<{ name: string; level: 'ok' | 'warn' | 'critical' | 'unknown'; used: number | null; limit: number | null; unit: string | null; note: string | null; readAt: string }>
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
  installedApp: { people: number; share: number | null; inPeriod: number }
  connectors: Array<{ provider: string; people: number; share: number | null }>
}

const BLUE = '#2a78d6'
const GRID = 'var(--color-line)'
const RAMP = ['#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf'] // light to dark: low to high
const CHANNEL: Record<string, string> = { whatsapp: 'WhatsApp', imessage: 'iMessage', telegram: 'Telegram', sms: 'SMS', email: 'Email', app: 'Impulse app' }
const PROVIDER: Record<string, string> = { google: 'Google Workspace', outlook: 'Outlook', github: 'GitHub', slack: 'Slack', notion: 'Notion', linear: 'Linear', granola: 'Granola', plaid: 'Bank accounts (Plaid)', shopify: 'Shop Pay', onepassword: '1Password', stripe: 'Stripe Link' }
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const show = (v: number | null, unit = '%') => (v === null ? '—' : `${v}${unit}`)
const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

function Tile({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <div className="text-fine text-ink-soft">{label}</div>
      <div className="mt-1 font-serif text-title leading-none">{value}</div>
      {note ? <div className="mt-2 text-fine text-ink-faint">{note}</div> : null}
    </div>
  )
}

const LEVEL = {
  critical: { label: 'Act now', className: 'bg-danger text-white' },
  warn: { label: 'Filling up', className: 'bg-[#f4c96b] text-neutral-900' },
  unknown: { label: 'Not read', className: 'bg-mist text-ink-soft' },
  ok: { label: 'Fine', className: 'bg-[#dcefe3] text-[#1f7a4d]' },
} as const

/** Every limit Impulse depends on, how full it is, read every five minutes by the leading copy. */
function Capacity({ rows }: { rows: Metrics['capacity'] }) {
  if (!rows.length) return null
  return (
    <Panel title="Capacity" note="Every limit Impulse depends on, read every five minutes. You are alerted at 70% and again at 90%.">
      <ul className="divide-y divide-line">
        {rows.map((r) => {
          const share = r.used !== null && r.limit ? Math.min(1, r.used / r.limit) : null
          const lvl = LEVEL[r.level] ?? LEVEL.unknown
          return (
            <li key={r.name} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-small">
              <span className={`w-24 shrink-0 rounded-full px-2 py-0.5 text-center text-fine font-medium ${lvl.className}`}>{lvl.label}</span>
              <span className="min-w-0 flex-1 font-medium">{r.name}</span>
              <span className="tabular-nums text-ink-soft">
                {share === null ? (r.note ?? '—') : `${Math.round(share * 100)}% · ${r.used} of ${r.limit} ${r.unit ?? ''}`}
              </span>
              {share !== null && r.note ? <span className="w-full pl-28 text-fine text-ink-faint">{r.note}</span> : null}
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

/** What /api/admin/health answers (src/metrics.ts health). */
interface Health {
  replica: string
  replies: { p50: number | null; p95: number | null; count: number }
  model: { calls: number; failed: number }
  channels: Array<{ channel: string; sent: number; refused: number }>
  webhooks: { taken: number; failed: number }
  pool: { total: number; inUse: number; waiting: number; longestWaitS: number } | null
  liveStreams: number | null
  db: { waiting: number; oldestS: number; later: number; runningReplies: number; running: number; dead: number; notifyPct: number; dbMb: number; tables: Array<{ name: string; mb: number }> } | null
}

const secs = (s: number | null) => (s === null ? '—' : s < 90 ? `${s} s` : `${Math.round(s / 60)} min`)
const rate = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 1000) / 10}%` : '—')

/** How Impulse is running now: the queue and the database from Postgres, the rest as the copy that answered counted it. */
function HealthPanel() {
  const h = useQuery({ queryKey: ['admin-health'], queryFn: () => api<Health>('/admin/health'), retry: false, refetchInterval: 30_000 })
  const d = h.data
  if (!d) return null
  const db = d.db
  return (
    <Panel title="Health" note={`How Impulse is running now. Replies, model calls, sends and webhooks are as copy ${d.replica} counted them since it started. The queue and the database are for every copy.`}>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Reply time, last 15 min" value={<>{secs(d.replies.p50)} <span className="text-ink-faint">/</span> {secs(d.replies.p95)}</>} note={`Half of replies within the first figure and 95% within the second, from ${d.replies.count} on this copy`} />
        <Tile label="Work waiting" value={db ? db.waiting : '—'} note={db ? `The oldest has waited ${secs(db.oldestS)}. ${db.later} check-ins and follow-ups are also queued.` : 'The database could not be read'} />
        <Tile label="Replies being written" value={db ? db.runningReplies : '—'} note={db ? `${db.running} jobs running on every copy` : undefined} />
        <Tile label="Closed undone, last hour" value={db ? db.dead : '—'} note="Jobs that used up their tries" />
        <Tile label="Model calls failed" value={rate(d.model.failed, d.model.calls)} note={`${d.model.failed} of ${d.model.calls}, our own rate limit aside`} />
        <Tile label="Webhooks not taken" value={d.webhooks.failed} note={`${d.webhooks.taken} taken`} />
        <Tile label="Database connections" value={d.pool ? <>{d.pool.inUse} <span className="text-ink-faint">of</span> {d.pool.total}</> : '—'} note={d.pool ? `${d.pool.waiting} waiting now, and the longest wait was ${d.pool.longestWaitS} s` : undefined} />
        <Tile label="Database size" value={db ? `${db.dbMb} MB` : '—'} note={db?.tables[0] ? `The largest table is ${db.tables[0].name} at ${db.tables[0].mb} MB` : undefined} />
        <Tile label="Live chat streams" value={d.liveStreams ?? '—'} note={db ? `The queue that carries them is ${db.notifyPct}% full` : undefined} />
      </div>
      {d.channels.length ? (
        <table className="mt-4 w-full text-small tabular-nums">
          <thead><tr className="text-left text-fine text-ink-faint"><th className="pb-1 font-normal">Channel</th><th className="pb-1 text-right font-normal">Sent</th><th className="pb-1 text-right font-normal">Refused</th><th className="pb-1 text-right font-normal">Refused share</th></tr></thead>
          <tbody>{d.channels.map((c) => <tr key={c.channel} className="border-t border-line"><td className="py-1.5">{CHANNEL[c.channel] ?? c.channel}</td><td className="text-right">{c.sent}</td><td className="text-right">{c.refused}</td><td className="text-right">{rate(c.refused, c.sent + c.refused)}</td></tr>)}</tbody>
        </table>
      ) : null}
    </Panel>
  )
}

function Panel({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="rounded-card border border-line bg-surface p-5">
      <h2 className="font-serif text-heading">{title}</h2>
      {note ? <p className="mt-1 text-small text-ink-soft">{note}</p> : null}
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
      <div className="mt-1 h-5 text-fine text-ink-soft">{h ? <><span className="font-medium text-ink">{fmt(h.v)}</span> on {shortDay(h.day)}</> : <>Latest: <span className="font-medium text-ink">{fmt(data.at(-1)?.v ?? 0)}</span></>}</div>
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
          <li key={s.step} className="grid grid-cols-[9.5rem_1fr_5.5rem] items-center gap-3 text-small">
            <span className="text-ink-soft">{s.step}</span>
            <span className="block h-4 rounded-r-[4px]" style={{ width: `${Math.max(s.people ? 1.5 : 0, (s.people / first) * 100)}%`, background: BLUE }} title={`${s.people} of ${first}`} />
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
  if (!cohorts.length) return <p className="text-small text-ink-soft">No sign-ups in the last eight weeks yet.</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-0.5 text-fine tabular-nums">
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
                return <td key={w} className={cn('rounded-[4px] px-2 py-1.5 text-center', step >= 3 ? 'text-white' : 'text-neutral-900')} style={{ background: v === 0 ? 'var(--color-mist)' : RAMP[step] }} title={`${v}% of ${c.size} wrote in week +${w}`}>{v}%</td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

interface PersonRow { id: string; name: string | null; phone: string; status: string; country: string | null; channel: string | null; joined: string; lastActive: string | null; messages30: number; activeDays30: number; tasks: number; connectors: number; usd30: number }
interface PersonDetail {
  id: string; name: string | null; phone: string; status: string; country: string | null; timeZone: string | null; language: string | null; channel: string | null
  joined: string; lastActive: string | null; firstMessage: string | null; cameByInvite: boolean; installedApp: string | null; days: number
  totals: { sent: number; received: number; activeDays: number; tasks: number; tasksDone: number; tasksFailed: number; usd: number; memories: number; schedules: number; proactive: number; proactiveAnswered: number | null }
  daily: Array<{ day: string; sent: number; received: number; usd: number }>
  channels: Array<{ channel: string; messages: number }>
  linked: string[]
  connectors: Array<{ provider: string; since: string }>
}
const STATUS: Record<string, string> = { active: 'Has access', waitlist: 'On the waitlist' }

/** One person's figures. Counts and dates only: no message text, and the phone number is masked. */
function Person({ id, onClose }: { id: string; onClose: () => void }) {
  const p = useQuery({ queryKey: ['admin-person', id], queryFn: () => api<PersonDetail>(`/admin/people/${id}`), retry: false })
  const d = p.data
  if (!d) return <div className="rounded-card border border-line bg-surface p-5 text-small text-ink-soft">{p.isError ? 'Could not load this person.' : 'Loading…'}</div>
  const t = d.totals
  return (
    <div className="rounded-card border border-ink/15 bg-surface p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-serif text-heading">{d.name ?? 'No name yet'}</h3>
          <p className="mt-0.5 text-small text-ink-soft">{d.phone} · {STATUS[d.status] ?? d.status}{d.country ? ` · ${d.country}` : ''}{d.timeZone ? ` · ${d.timeZone}` : ''}{d.cameByInvite ? ' · came by invite' : ''}{d.installedApp ? ` · installed the app ${when(d.installedApp)}` : ''}</p>
        </div>
        <button onClick={onClose} className="min-h-9 rounded-full border border-field px-3 py-1 text-small text-ink-soft hover:text-ink">Close</button>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Joined" value={<span className="text-heading">{when(d.joined)}</span>} note={`First message ${when(d.firstMessage)}`} />
        <Tile label="Last wrote" value={<span className="text-heading">{when(d.lastActive)}</span>} note={`${t.activeDays} active days in all`} />
        <Tile label="Messages" value={t.sent} note={`${t.received} from Impulse`} />
        <Tile label="Tasks" value={t.tasks} note={`${t.tasksDone} finished · ${t.tasksFailed} failed`} />
        <Tile label="Model spend, all time" value={`$${t.usd}`} />
        <Tile label="Messages Impulse started" value={t.proactive} note={`${show(t.proactiveAnswered)} answered within a day`} />
        <Tile label="Things remembered" value={t.memories} note={`${t.schedules} reminders and schedules running`} />
        <Tile label="Connected accounts" value={d.connectors.length} note={d.connectors.map((c) => PROVIDER[c.provider] ?? c.provider).join(', ') || 'None'} />
      </div>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <div><h4 className="text-small font-medium">Messages they sent per day</h4><Daily data={d.daily.map((r) => ({ day: r.day, v: r.sent }))} kind="columns" label="Messages sent per day" /></div>
        <div><h4 className="text-small font-medium">Model spend per day</h4><Daily data={d.daily.map((r) => ({ day: r.day, v: r.usd }))} kind="columns" unit="$" label="Model spend per day" /></div>
      </div>
      <p className="mt-3 text-small text-ink-soft">Channels: {d.channels.length ? d.channels.map((c) => `${CHANNEL[c.channel] ?? c.channel} (${c.messages})`).join(', ') : 'no messages yet'}. Linked: {d.linked.map((c) => CHANNEL[c] ?? c).join(', ') || 'none'}.</p>
    </div>
  )
}

/** Everyone, most recently active first; pick one to see their figures. */
function People() {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string>()
  const list = useQuery({ queryKey: ['admin-people', q], queryFn: () => api<{ people: PersonRow[] }>(`/admin/people?q=${encodeURIComponent(q)}`), retry: false })
  const rows = list.data?.people ?? []
  return (
    <Panel title="People" note="Pick someone to see how they use Impulse. Figures only. No message text, and phone numbers are masked.">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or number" aria-label="Search people" className="mb-3 h-10 w-full max-w-xs rounded-card border border-field bg-surface px-3 text-small outline-none focus:border-ink/40" />
      {open ? <div className="mb-4"><Person id={open} onClose={() => setOpen(undefined)} /></div> : null}
      <div className="overflow-x-auto">
        <table className="w-full text-small tabular-nums">
          <thead><tr className="text-left text-fine text-ink-faint"><th className="whitespace-nowrap pb-1 pr-3 font-normal">Person</th><th className="whitespace-nowrap pb-1 pr-3 font-normal">Status</th><th className="whitespace-nowrap pb-1 pr-3 font-normal">Joined</th><th className="whitespace-nowrap pb-1 pr-3 font-normal">Last wrote</th><th className="whitespace-nowrap pb-1 pl-4 text-right font-normal">Messages, 30 d</th><th className="whitespace-nowrap pb-1 pl-4 text-right font-normal">Active days, 30 d</th><th className="whitespace-nowrap pb-1 pl-4 text-right font-normal">Tasks</th><th className="whitespace-nowrap pb-1 pl-4 text-right font-normal">Accounts</th><th className="whitespace-nowrap pb-1 pl-4 text-right font-normal">Spend, 30 d</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} onClick={() => setOpen(r.id)} className={cn('cursor-pointer border-t border-line hover:bg-mist/60', open === r.id && 'bg-mist')}>
                <td className="whitespace-nowrap py-1.5 pr-3"><button className="-my-1 min-h-8 text-left font-medium underline-offset-2 hover:underline" onClick={() => setOpen(r.id)}>{r.name ?? 'No name yet'}</button><span className="ml-2 text-ink-faint">{r.phone}</span></td>
                <td className="whitespace-nowrap pr-3 text-ink-soft">{STATUS[r.status] ?? r.status}</td><td className="whitespace-nowrap pr-3">{when(r.joined)}</td><td className="whitespace-nowrap pr-3">{when(r.lastActive)}</td>
                <td className="pl-4 text-right">{r.messages30}</td><td className="pl-4 text-right">{r.activeDays30}</td><td className="pl-4 text-right">{r.tasks}</td><td className="pl-4 text-right">{r.connectors}</td><td className="pl-4 text-right">${r.usd30}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length ? <p className="mt-2 text-small text-ink-soft">{list.isLoading ? 'Loading…' : 'Nobody matches.'}</p> : null}
    </Panel>
  )
}

/** A lesson Impulse learned from what went wrong (/api/admin/lessons). The cases behind it are never shown. */
interface LessonRow { id: string; site: string | null; taskKind: string | null; text: string; status: 'active' | 'retired' | 'rejected'; support: number; retiredBy: string | null; reason: string | null; beforeTasks: number; beforeFailed: number; seenTasks: number; seenFailed: number; createdAt: string }

const LESSON_STATUS = {
  active: { label: 'In use', className: 'bg-[#dcefe3] text-[#1f7a4d]' },
  retired: { label: 'Retired', className: 'bg-mist text-ink-soft' },
  rejected: { label: 'Rejected', className: 'bg-danger text-white' },
} as const
const failedOf = (failed: number, all: number) => (all ? `${failed} of ${all} failed (${Math.round((failed / all) * 100)}%)` : 'none yet')

/** What Impulse learned from tasks that went wrong, for people who help improve it, and how each lesson is doing. */
function Lessons() {
  const list = useQuery({ queryKey: ['admin-lessons'], queryFn: () => api<{ lessons: LessonRow[] }>('/admin/lessons'), retry: false })
  const [busy, setBusy] = useState<string>()
  const rows = list.data?.lessons ?? []
  const set = async (id: string, status: 'active' | 'retired') => {
    setBusy(id)
    try {
      await api(`/admin/lessons/${encodeURIComponent(id)}`, { status })
      await list.refetch()
    } finally {
      setBusy(undefined)
    }
  }
  return (
    <Panel title="Lessons" note="What Impulse learned from tasks that went wrong, for people who help improve it. A lesson is used once cases from three people back it and the safety check passes it. It is retired by itself when the tasks that saw it fail more often than similar tasks did before.">
      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((l) => {
            const st = LESSON_STATUS[l.status] ?? LESSON_STATUS.retired
            return (
              <li key={l.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 py-3 text-small">
                <span className={`w-20 shrink-0 rounded-full px-2 py-0.5 text-center text-fine font-medium ${st.className}`}>{st.label}</span>
                <div className="min-w-0 flex-1 basis-64">
                  <div className="text-fine text-ink-faint">{l.site ?? 'Every task'}{l.taskKind ? ` · ${l.taskKind}` : ''} · {when(l.createdAt)}</div>
                  <p className="mt-0.5">{l.text}</p>
                  <p className="mt-1 text-fine text-ink-soft tabular-nums">Backed by {l.support} people. Before it, {failedOf(l.beforeFailed, l.beforeTasks)}. Since, {failedOf(l.seenFailed, l.seenTasks)}.</p>
                  {l.status !== 'active' && l.reason ? <p className="mt-1 text-fine text-ink-faint">{l.reason}</p> : null}
                </div>
                {l.status === 'active' ? (
                  <button disabled={busy === l.id} onClick={() => void set(l.id, 'retired').catch(() => undefined)} className="min-h-8 rounded-full border border-line px-3 py-1 text-ink-soft hover:text-ink disabled:opacity-50">Retire</button>
                ) : l.status === 'retired' ? (
                  <button disabled={busy === l.id} onClick={() => void set(l.id, 'active').catch(() => undefined)} className="min-h-8 rounded-full border border-line px-3 py-1 text-ink-soft hover:text-ink disabled:opacity-50">Restore</button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : <p className="text-small text-ink-soft">{list.isLoading ? 'Loading…' : list.isError ? 'Lessons could not be read.' : 'Nothing learned yet.'}</p>}
    </Panel>
  )
}

export function Admin() {
  useTitle('Dashboard')
  const [days, setDays] = useState(30)
  const m = useQuery({ queryKey: ['admin', days], queryFn: () => api<Metrics>(`/admin/metrics?days=${days}`), retry: false, refetchInterval: 60_000 })
  if (m.isError) return <div><h1 className="font-serif text-title">Dashboard</h1><p className="py-6 text-ink-soft">This page isn't available.</p></div>
  const d = m.data
  if (!d) return <PageSkeleton />
  const series = (k: 'active' | 'signups' | 'messages' | 'usd') => d.daily.map((r) => ({ day: r.day, v: r[k] }))
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-title">Dashboard</h1>
          <p className="mt-1 max-w-2xl text-small text-ink-soft">Someone is counted as active on a day they wrote to their Impulse, not when they signed in. Sign-up is open, so everyone who signs up is given access at once. People only wait if Impulse is at capacity or the waitlist is switched on. Updated {new Date(d.asOf).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
        </div>
        <div className="flex rounded-full border border-line bg-surface p-0.5 text-small" role="group" aria-label="Period">
          {[30, 90, 180].map((n) => (
            <button key={n} onClick={() => setDays(n)} className={cn('min-h-8 rounded-full px-3 py-1', days === n ? 'bg-ink text-paper' : 'text-ink-soft hover:text-ink')} aria-pressed={days === n}>{n} days</button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="People signed up" value={d.people.total} note={`${d.people.admitted} given access · ${d.people.waitlist} on the waitlist · ${d.people.newThisWeek} new this week · ${show(d.profileFinished)} finished their profile`} />
        <Tile label="Active today / week / month" value={<>{d.active.day} <span className="text-ink-faint">/</span> {d.active.week} <span className="text-ink-faint">/</span> {d.active.month}</>} note={`Stickiness (today ÷ month): ${show(d.active.stickiness)}`} />
        <Tile label="Adoption" value={show(d.adoption.rate)} note={`of people given access have written · ${show(d.adoption.usedATask)} started a task · ${show(d.adoption.connectedAnAccount)} connected an account`} />
        <Tile label="Churn (30 days)" value={show(d.churn.rate)} note={d.churn.activeBefore ? `${d.churn.lost} of ${d.churn.activeBefore} active the month before wrote nothing this month` : 'Needs people active more than 30 days ago'} />
        <Tile label="Tasks" value={d.tasks.started} note={`${show(d.tasks.successRate)} finished · ${d.tasks.failed} failed · ${d.tasks.open} open`} />
        <Tile label="Messages it started" value={d.proactive.sent} note={`${show(d.proactive.answeredWithinADay)} answered within a day`} />
        <Tile label={`Model spend, ${d.days} days`} value={`$${d.spend.usd}`} note={d.spend.perActivePerson === null ? 'No active people yet' : `$${d.spend.perActivePerson} per person active this month`} />
        <Tile label="Invites used" value={d.invites.used} />
        <Tile label="Installed the app" value={d.installedApp.people} note={`${show(d.installedApp.share)} of people given access · ${d.installedApp.inPeriod} in the last ${d.days} days · counted since 1 Dec 2026`} />
      </div>

      <Capacity rows={d.capacity} />
      <HealthPanel />

      <div className="grid gap-4 md:grid-cols-2">
        <Panel title="Active people per day" note="People who wrote to their Impulse that day."><Daily data={series('active')} kind="line" label="Active people per day" /></Panel>
        <Panel title="Sign-ups per day"><Daily data={series('signups')} kind="columns" label="Sign-ups per day" /></Panel>
        <Panel title="Messages received per day"><Daily data={series('messages')} kind="columns" label="Messages received per day" /></Panel>
        <Panel title="Model spend per day"><Daily data={series('usd')} kind="columns" unit="$" label="Model spend per day" /></Panel>
      </div>

      <Panel title="From sign-up to real use" note="Everyone who ever signed up. Each step is part of the one before, and the percentage is how many carried on."><Funnel steps={d.funnel} /></Panel>
      <Panel title="Retention by sign-up week" note="Of the people who joined in a week, the share who wrote to their Impulse in each week after."><Retention cohorts={d.cohorts} /></Panel>

      <Panel title="Channels" note={`Messages received in the last ${d.days} days.`}>
        {d.channels.length ? (
          <table className="w-full text-small tabular-nums">
            <thead><tr className="text-left text-fine text-ink-faint"><th className="pb-1 font-normal">Channel</th><th className="pb-1 text-right font-normal">People</th><th className="pb-1 text-right font-normal">Messages</th></tr></thead>
            <tbody>{d.channels.map((c) => <tr key={c.channel} className="border-t border-line"><td className="py-1.5">{CHANNEL[c.channel] ?? c.channel}</td><td className="text-right">{c.people}</td><td className="text-right">{c.messages}</td></tr>)}</tbody>
          </table>
        ) : <p className="text-small text-ink-soft">No messages yet.</p>}
      </Panel>

      <Panel title="Connected accounts" note="People with access who have connected each service. Someone can connect several.">
        {d.connectors.length ? (
          <table className="w-full text-small tabular-nums">
            <thead><tr className="text-left text-fine text-ink-faint"><th className="pb-1 font-normal">Service</th><th className="pb-1 text-right font-normal">People</th><th className="pb-1 text-right font-normal">Of people with access</th></tr></thead>
            <tbody>{d.connectors.map((c) => <tr key={c.provider} className="border-t border-line"><td className="py-1.5">{PROVIDER[c.provider] ?? c.provider}</td><td className="text-right">{c.people}</td><td className="text-right">{show(c.share)}</td></tr>)}</tbody>
          </table>
        ) : <p className="text-small text-ink-soft">Nobody has connected an account yet.</p>}
      </Panel>

      <People />

      <Lessons />

      <details className="rounded-card border border-line bg-surface p-5 text-small">
        <summary className="cursor-pointer font-medium">Daily figures as a table</summary>
        <table className="mt-3 w-full tabular-nums">
          <thead><tr className="text-left text-fine text-ink-faint"><th className="pb-1 font-normal">Day</th><th className="pb-1 text-right font-normal">Active</th><th className="pb-1 text-right font-normal">Sign-ups</th><th className="pb-1 text-right font-normal">Messages</th><th className="pb-1 text-right font-normal">Tasks</th><th className="pb-1 text-right font-normal">Spend</th></tr></thead>
          <tbody>{[...d.daily].reverse().map((r) => <tr key={r.day} className="border-t border-line"><td className="py-1">{shortDay(r.day)}</td><td className="text-right">{r.active}</td><td className="text-right">{r.signups}</td><td className="text-right">{r.messages}</td><td className="text-right">{r.tasks}</td><td className="text-right">${r.usd}</td></tr>)}</tbody>
        </table>
      </details>
    </div>
  )
}
