// What the chat can do at once, in the chat lane: talk, keep and forget what it knows, set reminders, start work. Each
// skill answers with what Impulse says (and a card where one helps). Anything that is real work becomes a task and
// answers at once; anything that deletes asks first (rules/gate.ts).
import type { ChatCard } from '@shared/chat'
import { nextRun } from '@shared/cron'
import { cancelNotify } from '@/lib/notify'
import { messages, notes, profile, schedules, type StoredNote, type TaskKind } from '../db/repo'
import { askJson } from '../model/ask'
import type { LocalModel } from '../model/types'
import { askYes, onYes } from '../rules/gate'
import { startTask } from '../work/runner'
import { armReminders } from '../reminders'
import { fit, roomFor } from './budget'
import { gather } from './context'
import { REMEMBER_RULE, REMEMBER_SCHEMA, TALK_RULE, VOICE } from './prompts'
import { cronOf, timeOf, whenLabel, type Repeat } from './when'

export interface Said { text: string; card?: ChatCard }
export interface Turn { model: LocalModel; text: string; messageId: string; topicId: string | null; route: { title?: string; goal?: string } }
export type SkillFn = (t: Turn) => Promise<Said[]>

/** Plain words: what a small model slips into its writing that Impulse never writes (AGENTS.md, Words). */
export function tidy(text: string): string {
  return text
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/;\s*/g, '. ')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const REPLY_TOKENS = 350

/** Asking what to call them, in the ways a reply does. */
const ASKS_NAME = /\b(what|how) (should|shall|can|do|may) i (call|address) you\b|\bwhat('s| is) your name\b|\byour name\?/i
const same = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * A small model copies from the conversation: told a name, it can repeat the welcome, question and all. Its reply
 * loses any sentence asking for the name once Impulse knows it, and any sentence Impulse said word for word in the
 * last few messages. The rule in the prompt asks the same, but only this holds every time.
 */
export function unrepeat(text: string, o: { name: string | null; said: string[] }): string {
  const before = new Set(o.said.flatMap((m) => m.split(/(?<=[.!?])\s+/)).map(same).filter((x) => x.split(' ').length >= 4))
  const kept = text.split(/(?<=[.!?])\s+/).filter((x) => !(o.name && ASKS_NAME.test(x)) && !before.has(same(x)))
  return kept.join(' ').trim()
}

export async function talk(t: Turn, rule = TALK_RULE, extra = ''): Promise<Said[]> {
  const g = await gather(t.text, { topic: t.topicId, skipId: t.messageId })
  const prompt = fit([...g.parts, ...(extra ? [{ title: 'What you found', text: extra, max: 4000 }] : []), { title: 'They just wrote', text: t.text, max: 2000, keep: true }, { text: rule, max: 400, keep: true }], roomFor(t.model.window, REPLY_TOKENS) - VOICE.length)
  const name = (await profile.get())?.name ?? null
  const said = (await messages.recent(6, t.topicId)).filter((m) => m.sender === 'impulse').map((m) => m.text)
  const text = unrepeat(tidy(await t.model.ask({ system: VOICE, prompt, maxTokens: REPLY_TOKENS, temperature: 0.6, lane: 'chat' })), { name, said })
  return [{ text: text || (name ? `Nice to meet you, ${name}. What can I do for you?` : 'Sorry, I lost my words there. Could you say that again?') }]
}

const remember: SkillFn = async (t) => {
  const g = await gather(t.text, { recent: 2, topic: t.topicId, skipId: t.messageId })
  const prompt = fit([g.parts[0]!, g.parts[4]!, { title: 'They just wrote', text: t.text, max: 2000, keep: true }], roomFor(t.model.window, 400))
  const r = await askJson<{ notes: Array<{ kind: string; subject?: string; text: string }>; reply: string }>(t.model, { system: `${VOICE}\n\n${REMEMBER_RULE}`, prompt, schema: REMEMBER_SCHEMA, maxTokens: 400, lane: 'chat' })
  const refused: string[] = []
  for (const n of r.notes) {
    const kept = await notes.keep({ kind: n.kind, subject: n.subject ?? null, text: n.text, basis: 'said' })
    if ('refused' in kept) refused.push(kept.refused)
  }
  if (refused.length) return [{ text: `I won't keep that one, because it has ${refused[0]} in it. Things like that are safer in a password manager than in my notes.` }]
  return [{ text: tidy(r.reply) || "Got it, I'll remember that." }]
}

const know: SkillFn = async () => {
  const all = await notes.all()
  if (!all.length) return [{ text: "I don't know much about you yet. Tell me anything you'd like me to keep in mind, like what you like or who matters to you, and I'll remember it." }]
  const line = (n: StoredNote) => `${n.subject ? `${n.subject}, ` : ''}${n.text}${n.basis === 'inferred' ? ' (my guess)' : ''}`
  const shown = all.slice(0, 20).map(line)
  return [{ text: `Here's what I know about you.\n\n${shown.join('\n')}${all.length > 20 ? `\n\nAnd ${all.length - 20} more things. Ask me about anything specific.` : ''}` }]
}

const forget: SkillFn = async (t) => {
  const found = await notes.search(t.text, 5)
  if (!found.length) return [{ text: "I don't have anything kept on that, so there's nothing to forget." }]
  const id = await askYes({ kind: 'forget', text: found.length === 1 ? `Forget that ${found[0]!.text.replace(/\.$/, '')}?` : `Forget these ${found.length} things?`, yes: 'Forget', reason: found.map((n) => n.text).join(' · '), args: { ids: found.map((n) => n.id) } })
  return [{ text: found.length === 1 ? 'This is what I have on that. Should I forget it?' : 'These are what I have on that. Should I forget them?', card: { kind: 'choice', question: id } }]
}
onYes('forget', async (args) => {
  const n = await notes.forget((args.ids as string[]) ?? [])
  return n === 1 ? "Done, I've forgotten it." : `Done, I've forgotten all ${n}.`
})

const REMIND_SCHEMA = {
  type: 'object',
  properties: {
    what: { type: 'string', maxLength: 200 },
    when: { type: 'string', maxLength: 100 },
    repeat: { type: 'string', enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly'] },
  },
  required: ['what', 'when', 'repeat'],
  additionalProperties: false,
}
const REMIND_RULE = 'They want a reminder. Give what to remind them of, in their own words as a short line ("Call Mom"), when, copying the words they used for the time exactly ("tomorrow at 7", "in 20 minutes", "every Monday at 9am"), and whether it repeats. Answer in JSON.'

/** Sets a reminder: the model copies the words, code reads the time, and the phone keeps the notification. */
const remind: SkillFn = async (t) => {
  const r = await askJson<{ what: string; when: string; repeat: Repeat }>(t.model, { system: REMIND_RULE, prompt: `It is ${new Date().toString()}.\n\nThey wrote: ${t.text}`, schema: REMIND_SCHEMA, maxTokens: 150, lane: 'chat' })
  const now = new Date()
  const first = timeOf(r.when, now) ?? timeOf(t.text, now)
  if (!first) return [{ text: 'When should I remind you?' }]
  const cron = cronOf(first, r.repeat)
  await schedules.add({ what: 'reminder', words: r.what, setBy: 'person', at: first.toISOString(), cron: cron ?? null, nextAt: first.toISOString() })
  await armReminders(now)
  return [{ text: `Sure, I'll remind you ${whenLabel(first, now, r.repeat)}.` }]
}

/** What is set, and stopping one, matched on the words. */
const reminders: SkillFn = async (t) => {
  const set = await schedules.active()
  const now = new Date()
  const stop = /\b(cancel|stop|delete|remove|turn off|don'?t remind|no longer)\b/i.test(t.text)
  if (!set.length) return [{ text: "You don't have any reminders set." }]
  if (stop) {
    const words = t.text.toLowerCase().split(/\W+/).filter((w) => w.length > 2)
    const scored = set.map((s) => ({ s, n: words.filter((w) => s.words.toLowerCase().includes(w)).length })).sort((a, b) => b.n - a.n)
    const pick = scored[0]!.n > 0 ? scored[0]!.s : set.length === 1 ? set[0]! : undefined
    if (!pick) return [{ text: `Which one should I stop? You have ${set.map((s) => `"${s.words}"`).join(', ')}.` }]
    await schedules.cancel(pick.id)
    await cancelNotify(pick.notification)
    return [{ text: `Okay, I've stopped the reminder to ${pick.words.charAt(0).toLowerCase()}${pick.words.slice(1)}.` }]
  }
  const line = (s: (typeof set)[number]) => `${s.words}, ${s.nextAt ? whenLabel(new Date(s.nextAt), now, s.cron ? 'none' : 'none') : ''}${s.cron ? ' and then it repeats' : ''}`
  return [{ text: `Here's what I'll remind you about.\n\n${set.map(line).join('\n')}` }]
}

/** The next time of a repeating reminder after it fires (cron, in their time zone). */
export async function nextOf(cron: string, after: Date): Promise<Date | undefined> {
  return nextRun(cron, (await profile.get())?.timeZone ?? 'UTC', after)
}

const WRITES = /\b(send|write|reply|respond|draft|compose|forward)\b|^\s*(please\s+)?(e-?mail|text|message)\s+(?!me\b)\w/i
const ABOUT_MAIL = /\b(e-?mails?|mail|inbox)\b/i
const READS = /\b(check|read|any|latest|last|new|unread|recent|show|summari[sz]e|look|what('s| is| did| came)|who)\b/i

/**
 * The kind of work a goal is, in code: the model words the goal, but a small one cannot be trusted to tell "check my
 * email" from "email Sam". Only writing becomes a draft, and asking about their own mail is read from the account
 * ('accounts', answered in the chat), never drafted.
 */
export function taskKind(goal: string): TaskKind | 'accounts' {
  if (WRITES.test(goal)) return 'mail'
  if (ABOUT_MAIL.test(goal) && READS.test(goal)) return 'accounts'
  if (/\b(order|buy|book|reserve|purchase|sign up|fill|apply|cancel my|website|site|cart|checkout)\b/i.test(goal)) return 'browse'
  if (/\b(plan|itinerary|trip|schedule)\b/i.test(goal)) return 'plan'
  return 'research'
}

/** Real work: a task that runs in the background. The chat answers at once with its card. */
const task: SkillFn = async (t) => {
  // The model writes the goal in its own words, which may leave out a link they gave: the links go with it.
  const said = t.route.goal?.trim() || t.text
  const lost = (t.text.match(/https?:\/\/\S+/g) ?? []).filter((u) => !said.includes(u))
  const goal = lost.length ? `${said} ${lost.join(' ')}` : said
  const title = t.route.title?.trim() || goal.split(/\s+/).slice(0, 6).join(' ')
  const kind = taskKind(goal)
  if (kind === 'accounts') {
    const read = late.get('accounts')
    if (read) return read(t)
  }
  const id = await startTask({ title, goal, kind: kind === 'accounts' ? 'research' : kind, messageId: t.messageId })
  return [{ text: "On it. I'll work on this in the background and tell you here when it's done.", card: { kind: 'task', task: id } }]
}

/** Skills whose work is in a later part of the app register themselves here (calendar, contacts, people). */
const late = new Map<string, SkillFn>()
export function addSkill(name: string, fn: SkillFn) {
  late.set(name, fn)
}

export const SKILLS: Record<string, SkillFn> = {
  talk: (t) => talk(t),
  remember,
  know,
  forget,
  remind,
  reminders,
  task,
}

export function skillFor(name: string): SkillFn {
  return late.get(name) ?? SKILLS[name] ?? SKILLS.talk!
}
