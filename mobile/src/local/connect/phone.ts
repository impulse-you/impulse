// The phone's own calendar and contacts, the first things Impulse is connected to. They need no sign-in: the phone
// already holds the person's Google, iCloud and work calendars, and their contacts. Each is asked for on first use,
// with the phone's own question. The calendar uses expo-calendar's long-standing calls, which work in Expo Go too (its
// newer ones are a stub there). Nothing read here is kept: it is read when a request needs it.
import { ContactField, Contact, getPermissionsAsync as contactsAllowed, requestPermissionsAsync as askContacts } from 'expo-contacts'
import * as Calendar from 'expo-calendar/legacy'
import { Platform } from 'react-native'
import { askJson } from '../model/ask'
import { askYes, onYes } from '../rules/gate'
import { addSkill, talk, type SkillFn } from '../engine/skills'
import { timeOf, whenLabel } from '../engine/when'
import { findRecipientWith } from '../work/mail'

// ---- Calendar --------------------------------------------------------------------------------------------------

export interface CalEvent { id: string; title: string; start: Date; end: Date; allDay: boolean; location?: string }

async function calendarAllowed(): Promise<boolean> {
  const p = await Calendar.getCalendarPermissionsAsync()
  if (p.granted) return true
  if (!p.canAskAgain) return false
  return (await Calendar.requestCalendarPermissionsAsync()).granted
}

/** Every event on the phone's calendars between two times, earliest first. */
export async function eventsBetween(from: Date, to: Date): Promise<CalEvent[]> {
  const cals = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT)
  if (!cals.length) return []
  const evs = await Calendar.getEventsAsync(cals.map((c) => c.id), from, to)
  return evs
    .map((e) => ({ id: e.id, title: e.title || 'Busy', start: new Date(e.startDate), end: new Date(e.endDate), allDay: !!e.allDay, ...(e.location ? { location: e.location } : {}) }))
    .sort((a, b) => a.start.getTime() - b.start.getTime())
}

/** The calendar new events go in: the phone's default where it has one, else the first one that can be written. */
async function writable(): Promise<string | undefined> {
  if (Platform.OS === 'ios') {
    const d = await Calendar.getDefaultCalendarAsync().catch(() => undefined)
    if (d?.id) return d.id
  }
  const cals = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT)
  return (cals.find((c) => c.allowsModifications && c.isPrimary) ?? cals.find((c) => c.allowsModifications))?.id
}

export const eventLine = (e: CalEvent, now: Date) => `${e.title}, ${e.allDay ? `all day ${whenLabel(e.start, now).replace(/ at .*/, '')}` : `${whenLabel(e.start, now)} to ${e.end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase()}`}${e.location ? `, at ${e.location}` : ''}`

/** The free stretches of at least `minutes` between 8 am and 9 pm, day by day, from a list of busy events. */
export function freeTimes(events: CalEvent[], from: Date, to: Date, minutes = 30): Array<{ start: Date; end: Date }> {
  const out: Array<{ start: Date; end: Date }> = []
  for (let day = new Date(from.getFullYear(), from.getMonth(), from.getDate()); day < to; day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)) {
    let cursor = new Date(Math.max(new Date(day).setHours(8, 0, 0, 0), from.getTime()))
    const close = new Date(Math.min(new Date(day).setHours(21, 0, 0, 0), to.getTime()))
    for (const e of events.filter((x) => !x.allDay && x.end > cursor && x.start < close)) {
      if (e.start.getTime() - cursor.getTime() >= minutes * 60_000) out.push({ start: cursor, end: e.start })
      if (e.end > cursor) cursor = e.end
    }
    if (close.getTime() - cursor.getTime() >= minutes * 60_000) out.push({ start: cursor, end: close })
  }
  return out
}

const CALENDAR_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['look', 'free', 'add', 'cancel'] },
    range: { type: 'string', maxLength: 80 },
    title: { type: 'string', maxLength: 120 },
    when: { type: 'string', maxLength: 80 },
    minutes: { type: 'integer' },
  },
  required: ['action'],
  additionalProperties: false,
}
const CALENDAR_RULE = 'They asked about their calendar. Say what to do: look (what is on it), free (when they are free), add (put an event on it) or cancel (take one off). Copy the words they used for the days or times exactly in range or when ("tomorrow", "this weekend", "Friday at 3pm"). For add, the title and how many minutes it lasts. For cancel, the title of the event. Answer in JSON.'

/** The span of days the words name: today (from now) when they name none, this weekend, the coming week, or one day. */
export function rangeOf(words: string | undefined, now: Date): { from: Date; to: Date } {
  const dayOf = (d: Date, plus = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus)
  const today = dayOf(now)
  const w = (words ?? '').toLowerCase()
  if (/week ?end/.test(w)) {
    const sat = dayOf(now, (6 - now.getDay() + 7) % 7)
    return { from: sat.getTime() === today.getTime() ? now : sat, to: dayOf(sat, 2) }
  }
  if (/this week|next (few|\d+) days|coming days/.test(w)) return { from: now, to: dayOf(now, 7) }
  const at = w ? timeOf(w, now) : undefined
  if (!at) return { from: now, to: dayOf(now, 1) }
  const day = dayOf(at)
  return { from: day.getTime() === today.getTime() ? now : day, to: dayOf(day, 1) }
}

const calendarSkill: SkillFn = async (t) => {
  if (!(await calendarAllowed())) return [{ text: "I can't see your calendar yet. Allow Impulse to use it in your phone's settings, and ask me again." }]
  const r = await askJson<{ action: 'look' | 'free' | 'add' | 'cancel'; range?: string; title?: string; when?: string; minutes?: number }>(t.model, { system: CALENDAR_RULE, prompt: `It is ${new Date().toString()}.\n\nThey wrote: ${t.text}`, schema: CALENDAR_SCHEMA, maxTokens: 150, lane: 'chat' })
  const now = new Date()
  if (r.action === 'add') {
    const start = timeOf(r.when ?? t.text, now)
    if (!start) return [{ text: 'When should I put it on your calendar?' }]
    const id = await writable()
    if (!id) return [{ text: "I couldn't find a calendar on this phone that I can add to." }]
    const minutes = r.minutes && r.minutes > 0 && r.minutes <= 24 * 60 ? r.minutes : 60
    const title = r.title?.trim() || 'Event'
    await Calendar.createEventAsync(id, { title, startDate: start, endDate: new Date(start.getTime() + minutes * 60_000) })
    return [{ text: `Done, ${title} is on your calendar ${whenLabel(start, now)}.` }]
  }
  const { from, to } = rangeOf(r.range ?? r.when, now)
  const events = await eventsBetween(from, to)
  if (r.action === 'cancel') {
    const words = (r.title ?? t.text).toLowerCase().split(/\W+/).filter((w) => w.length > 2)
    const match = events.map((e) => ({ e, n: words.filter((w) => e.title.toLowerCase().includes(w)).length })).sort((a, b) => b.n - a.n)[0]
    if (!match || match.n === 0) return [{ text: "I couldn't find that event on your calendar. Which day is it on?" }]
    const q = await askYes({ kind: 'calendar_delete', text: `Take ${match.e.title} off your calendar?`, yes: 'Take it off', reason: eventLine(match.e, now), args: { id: match.e.id, title: match.e.title } })
    return [{ text: 'Should I take this one off your calendar?', card: { kind: 'choice', question: q } }]
  }
  if (r.action === 'free') {
    const free = freeTimes(events, from, to, r.minutes && r.minutes > 0 ? r.minutes : 30)
    const lines = free.slice(0, 8).map((f) => `${whenLabel(f.start, now)} until ${f.end.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase()}`)
    return talk(t, 'Tell them when they are free, from the free times below, in a short friendly answer.', lines.join('\n') || 'No free time in that span.')
  }
  const lines = events.slice(0, 20).map((e) => eventLine(e, now))
  return talk(t, 'Answer what they asked about their calendar from the events below, in a short friendly answer. If there are none, say their calendar is clear.', lines.join('\n') || 'Nothing on the calendar in that span.')
}

onYes('calendar_delete', async (a) => {
  await Calendar.deleteEventAsync(String(a.id))
  return `Done, ${String(a.title)} is off your calendar.`
})

// ---- Contacts --------------------------------------------------------------------------------------------------

export interface Person { name: string; phones: string[]; emails: string[] }

async function contactsReady(): Promise<boolean> {
  const p = await contactsAllowed()
  if (p.granted) return true
  if (!p.canAskAgain) return false
  return (await askContacts()).granted
}

/** The phone's contacts whose name has every word asked for, best match first. */
export async function findPeople(name: string, limit = 5): Promise<Person[]> {
  if (!(await contactsReady())) return []
  const want = name.toLowerCase().split(/\s+/).filter(Boolean)
  const out: Person[] = []
  for (let offset = 0; offset < 5000; offset += 500) {
    const page = (await Contact.getAllDetails([ContactField.FULL_NAME, ContactField.PHONES, ContactField.EMAILS], { limit: 500, offset })) as Array<{ fullName?: string; phones?: Array<{ number?: string }>; emails?: Array<{ address?: string }> }>
    for (const c of page) {
      const full = (c.fullName ?? '').toLowerCase()
      if (want.length && want.every((w) => full.includes(w))) out.push({ name: c.fullName ?? '', phones: (c.phones ?? []).map((p) => p.number ?? '').filter(Boolean), emails: (c.emails ?? []).map((e) => e.address ?? '').filter(Boolean) })
    }
    if (page.length < 500) break
  }
  return out.sort((a, b) => a.name.length - b.name.length).slice(0, limit)
}

const contactSkill: SkillFn = async (t) => {
  const r = await askJson<{ name: string }>(t.model, { system: 'They asked for someone from their contacts. Give the person’s name as they wrote it, without "my" or titles. Answer in JSON.', prompt: t.text, schema: { type: 'object', properties: { name: { type: 'string', maxLength: 80 } }, required: ['name'], additionalProperties: false }, maxTokens: 40, lane: 'chat' })
  if (!(await contactsReady())) return [{ text: "I can't see your contacts yet. Allow Impulse to use them in your phone's settings, and ask me again." }]
  const found = await findPeople(r.name)
  if (!found.length) return [{ text: `I couldn't find ${r.name} in your contacts.` }]
  const line = (p: Person) => [p.name, ...p.phones.slice(0, 2), ...p.emails.slice(0, 2)].join('\n')
  return [{ text: found.length === 1 ? line(found[0]!) : `I found a few.\n\n${found.slice(0, 3).map(line).join('\n\n')}` }]
}

addSkill('calendar', calendarSkill)
addSkill('contact', contactSkill)
findRecipientWith(async (name) => {
  const [p] = await findPeople(name, 1)
  return p ? { ...(p.emails[0] ? { email: p.emails[0] } : {}), ...(p.phones[0] ? { phone: p.phones[0] } : {}) } : undefined
})
