// What the voice on a call knows about the person it is talking to, before either says a word: who they are,
// what Impulse remembers, the recent chat and their tasks. In chat the agent is given all of this on every
// turn; on a call the voice model had none of it, so it told a caller it held no data on them and could not
// recall a chat from an hour before.
//
// It is private, so it is only built for a caller known to be the person (see claimCall).
import { memory, messages, schedules, tasks, type User } from '../db/repo.ts'
import { callText, recentCalls } from './history.ts'

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, ' ')
const at = (d: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).format(d)

/** The briefing, as text for the voice model's instructions. Bounded, newest things kept. */
export async function callBrief(u: User, now = new Date()): Promise<string> {
  const tz = u.timeZone
  const [remembered, seen, recent, open, done, scheds, phoned] = await Promise.all([
    // Observations have their own line below: hundreds of them once pushed every note about the person out.
    memory.search(u.id, '', 20, { except: ['rule', 'howto', 'observation'] }),
    memory.observations(u.id, 10),
    messages.recent(u.id, 40),
    tasks.open(u.id),
    tasks.recent(u.id, 8),
    schedules.active(u.id, 10),
    recentCalls(u.id, 3, 14, now),
  ])
  const lines: string[] = []
  lines.push(`Who they are: ${u.name ?? 'name not known'}${u.email ? `, ${u.email}` : ''}; country ${u.country ?? 'not known'}; it is ${at(now, tz)} where they are (${tz}).`)
  if (remembered.length) lines.push(`What you remember about them:\n${remembered.map((m) => `- ${clip(m.text, 240)}`).join('\n')}`)
  if (seen.length) lines.push(`Noticed in their connected accounts:\n${seen.map((o) => `- ${clip(o.text, 200)}`).join('\n')}`)
  const chat = recent.filter((m) => m.channel !== 'email' && m.body).slice(-30)
  if (chat.length) lines.push(`Your recent chat with them, oldest first (you are "You"):\n${chat.map((m) => `[${at(m.createdAt, tz)}] ${m.direction === 'in' ? 'Them' : 'You'}: ${clip(m.body ?? '', 320)}`).join('\n')}`)
  if (phoned.length) lines.push(`Your earlier calls with them, oldest first (you are "Impulse"):\n${[...phoned].reverse().map((c) => callText(c, at(c.at, tz), 1500)).join('\n\n')}`)
  if (open.length) lines.push(`Tasks you are working on for them:\n${open.map((t) => `- ${clip(t.title, 120)}: ${t.waitingFor ? `waiting for them: ${clip(t.waitingFor, 200)}` : 'in progress'}`).join('\n')}`)
  const finished = done.filter((t) => t.status === 'done' || t.status === 'failed').slice(0, 6)
  if (finished.length) lines.push(`Tasks that ended recently:\n${finished.map((t) => `- ${clip(t.title, 120)}: ${t.status === 'done' ? 'done' : 'did not work'}. ${clip(t.result ?? '', 260)}`).join('\n')}`)
  if (scheds.length) lines.push(`Reminders and regular jobs:\n${scheds.map((s) => `- ${clip(s.title, 120)}${s.nextRunAt ? `, next ${at(s.nextRunAt, tz)}` : ''}`).join('\n')}`)
  // A long history must not crowd out the rest of the instructions.
  const text = lines.join('\n\n')
  return text.length > 12_000 ? `${text.slice(0, 12_000)}…` : text
}
