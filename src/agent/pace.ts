// When Impulse messages first, and how a person sets the pace.
//
// The rules are Instinct's, as it describes them itself (seen by the owner, 2026-12-01). It messages first
// only when there is a reason to:
//   1. reminders the person asked for, at the time they set;
//   2. work it is doing for them: when it is done, or when it is blocked and needs their answer;
//   3. things they asked it to watch, when they happen;
//   4. mail that needs them: a real person waiting on a reply or an action by a date soon, or a bill due soon;
//   5. time-sensitive risks: where waiting would cost them money, a deadline or their reputation. A notice that
//      something of theirs will be suspended, cancelled or lost unless they act by a date is one of these, though
//      it comes by mail: it is held as `time_sensitive` (connect/deadlines.ts), so it is raised at every pace and
//      with mail turned off, and it is told here under 5 so that what Impulse says is what is in force;
//   6. connection requests;
//   7. light check-ins: weekend plans on Thursday evenings, and a short note the night before when tomorrow
//      has something on it.
// It stays quiet about newsletters, promotions, digests, shipping and delivery alerts, routine updates with
// nothing to do, unsent drafts and old threads, money or accounts beyond what was asked, and late at night
// unless it is urgent. Nothing that sends, books or pays happens without asking. When they do not reply it
// spaces its follow-ups out, then drops the matter and says so once.
//
// The person sets the pace: "less", "more" or "only urgent", and any one kind can be turned off. Kinds 1, 2,
// 3 and 6 are never held back by the pace: they are things the person asked for, or that need their word.
// The rest are raised by the unprompted checks (worker.ts) and by planned offers (memory/patterns.ts), each
// with a kind, and what a person has chosen is applied here, in code, not left to a prompt.

export type Pace = 'more' | 'normal' | 'less' | 'urgent'
/** What an unprompted message is about. */
/** `people`: the one-time suggestion to bring the people they plan with (see people/nudge.ts). */
/** `prep`: a doc made unasked before an event that matters, with its link (worker.ts initiativeCheck, pages/doc.ts). */
/** `brief`: the morning message, prepared overnight (brief/). */
export type Kind = 'work' | 'time_sensitive' | 'mail' | 'night_before' | 'weekend' | 'follow_up' | 'idea' | 'people' | 'prep' | 'brief'
export const KINDS: Kind[] = ['work', 'time_sensitive', 'mail', 'night_before', 'weekend', 'follow_up', 'idea', 'people', 'prep', 'brief']

/** The kinds a person can turn off by name, as they would say it. */
export const SWITCHES: Record<string, Kind> = { nightly: 'night_before', thursday: 'weekend', mail: 'mail', follow_ups: 'follow_up', ideas: 'idea', prep_docs: 'prep', morning: 'brief' }

export interface Proactive {
  pace?: Pace
  off?: string[]
}

export const prefsOf = (u: { proactive?: unknown } | undefined | null): Proactive => {
  const p = (u?.proactive ?? {}) as Proactive
  return { pace: (['more', 'less', 'urgent'] as Pace[]).includes(p.pace as Pace) ? p.pace : 'normal', off: Array.isArray(p.off) ? p.off.filter((x) => x in SWITCHES) : [] }
}

const AT_PACE: Record<Pace, Kind[]> = {
  // Only what cannot wait.
  urgent: ['time_sensitive'],
  // What they asked for and what has a clock on it; no check-ins.
  less: ['work', 'time_sensitive', 'mail'],
  // Instinct's defaults: its morning message, and a doc made ahead of what matters (the owner's recording, 2026-12-13).
  normal: ['work', 'time_sensitive', 'mail', 'night_before', 'weekend', 'follow_up', 'people', 'prep', 'brief'],
  // The same, and now and then a useful idea.
  more: ['work', 'time_sensitive', 'mail', 'night_before', 'weekend', 'follow_up', 'idea', 'people', 'prep', 'brief'],
}

/** Whether something of this kind may be raised unasked with this person, given the pace they set. */
export function mayRaise(kind: Kind | undefined, prefs: Proactive): boolean {
  if (!kind) return true
  const p = prefsOf({ proactive: prefs })
  if ((p.off ?? []).some((name) => SWITCHES[name] === kind)) return false
  return AT_PACE[p.pace ?? 'normal'].includes(kind)
}

/** The pace as one line for the agent, so what it tells the person is what is in force. */
export function paceLine(prefs: Proactive): string {
  const p = prefsOf({ proactive: prefs })
  const off = (p.off ?? []).length ? ` Turned off: ${p.off!.join(', ')}.` : ''
  const what = { more: 'more (the defaults, plus now and then a useful idea)', normal: 'the default', less: 'less (work they asked for and things with a clock on them; no check-ins)', urgent: 'only urgent (only what cannot wait)' }[p.pace ?? 'normal']
  return `How much they want to hear from you unasked: ${what}.${off}`
}

/**
 * What Impulse tells a person about when it writes first: the facts to answer from, in the agent's own words.
 * Kept beside the rules above so the answer and the behaviour cannot drift apart.
 */
export const WHEN_I_WRITE_FIRST = `When you message first (answer from this when they ask, in your own words; the short version first, the full lists only if they ask for everything):
You message first only when there is a reason to.
Unasked, by default:
1. Reminders they asked for, at the time they set.
2. Work you are doing for them: when it is done, or when you are blocked and need their answer (a code, an address, a pick between options).
3. Things they asked you to watch: you tell them when they happen.
4. Mail that needs them: a real person who is waiting on a reply or an action by a date soon, or a bill due soon. Only that.
5. Time-sensitive risks: something where waiting would cost them money, a deadline or their reputation, like a notice that something of theirs will be suspended, cancelled or lost unless they act by a date. These are raised whatever the pace, and with mail turned off.
6. Connection requests: when someone's Impulse wants to connect, you tell them and they decide.
7. Light check-ins: weekend plans on Thursday evenings, and a short note the night before when tomorrow has something on it, like an appointment or a booking.
Not unasked: newsletters, promotions, digests, shipping and delivery alerts; routine updates with nothing for them to do; their unsent drafts or old threads; anything about their money or accounts beyond what they asked you to do; late at night (22:00 to 08:00 their time), unless it cannot wait for the morning. Anything that sends, books or pays: you always ask first.
When they do not reply you space your follow-ups out, then drop it and say so once.
They set the pace: "less", "more" or "only urgent" (set_pace), and mail, follow-ups, ideas and the light check-ins can each be turned off, including the nightly and the Thursday ones. Apply what they say at once and confirm it.`
