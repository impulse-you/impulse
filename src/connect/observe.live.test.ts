// A live check of what a scripted model cannot show: that the real fast model asks for a registrar's notice in full
// when its preview leaves the date out, and then gives the deadline on the right day. "12/10/2026" in a mail sent on
// 25 November is 10 December, not 12 October. The notice is the one that went unraised (the owner's, 2026-12-09),
// with made-up names and key. Run with npm run test:live.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { config } from '../config.ts'
import type { Distilled } from './observe.ts'

const live = { skip: process.env.IMPULSE_LIVE === '1' ? false : 'set IMPULSE_LIVE=1' }

// The model call records its cost, so the database is open by the end: closed here, or the run never ends.
after(async () => {
  if (!live.skip) await (await import('../db/pool.ts')).closeDb()
})

const HEAD = 'Today: Wednesday, 25 November 2026 (Asia/Kolkata).\n\nAlready known:\n(nothing)\n\nTheir orders in the ledger (id | day | item | seller | order number | status):\n(none)\n\n'
const FROM = 'Registrar Support <support@registrar.example>'
const SUBJECT = 'Action required: Verify your contact information for your domain(s)'
const SNIPPET = 'Your information must be accurate and current Please verify your contact information Dear Sam, We need you to confirm that the contact information we have for one or more of your domains is correct:'
const TEXT = 'Your information must be accurate and current\n# Please verify your contact information Dear Sam,\n\nWe need you to confirm that the contact information we have for one or more of your domains is correct:\n\n| Name | Sam Rivera |\n| Email Address | sam@example.com |\n\n*Domains:*\n\nexample.you\n\nIf you do not verify your contact information by 12/10/2026, your domains will be suspended.\n\n*What to do next*\n\nVerify your contact information through the verification link below. No further action is required.\n\n[Verify your contact information]([link])'

async function reading(what: string, head = HEAD): Promise<Distilled> {
  const { decide } = await import('../agent/claude.ts')
  const { DISTIL_RULE, DISTIL_SCHEMA } = await import('./observe.ts')
  return decide<Distilled>({ purpose: 'live-check', model: config.models.fast, system: DISTIL_RULE, input: head + what, schema: DISTIL_SCHEMA })
}

test('Claude: a notice whose preview leaves out the date is asked for in full', live, async () => {
  const r = await reading(['Recent email (newest first):', `- 2026-11-25T14:37:37.000Z | ${FROM} | ${SUBJECT} | ${SNIPPET} | #1`, '- 2026-11-25T09:02:11.000Z | Asha <asha@example.com> | Lunch on Friday? | Are you free at one on Friday? The new place by the station. | #2'].join('\n'))
  assert.deepEqual(r.read, [1])
})

test('Claude: the notice in full gives its deadline, on the right day', live, async () => {
  const r = await reading(['These mails in full (each under its number, when it was sent, who sent it and its subject; a long one is cut short):', `#1 | sent 2026-11-25T14:37:37.000Z | ${FROM} | ${SUBJECT}\n${TEXT}`].join('\n\n'))
  assert.equal(r.deadlines?.length, 1)
  const d = r.deadlines![0]!
  assert.deepEqual([d.by, d.mail, d.about_them], ['2026-12-10', 1, true])
  assert.match(d.what, /example\.you|domain/i)
  assert.doesNotMatch(d.what, /https?:/)
  // What it lists in read here is not checked either: about half the time it asks again for the mail it was just
  // given, and distil follows read only from the first reading.
  // The highlight is not checked here: the model sets one for this notice about half the time, whatever the rule
  // says, so distil drops it in code when a deadline was found (tests/mail-deadlines.test.ts).
})

// A deadline that is already among the notes still gets its reminders. The owner's car cover ran out on the 24th:
// the insurer's mails had been noted for days, a reminder to finish the inspection came, and nothing was planned,
// because the reading was told to leave out what the notes already had. The other assistant raised it that morning.
test('Claude: a reminder about something already noted is still listed as a deadline, on the day the notes give', live, async () => {
  const head = 'Today: Thursday, 10 December 2026 (Asia/Kolkata).\n\nAlready known:\n- Insurer car insurance policy expires 24 Dec 2026; renewal is pending, and a renewal mail was sent 9 Dec 2026 at 13:33 IST.\n- Insurer asked you to complete a PreInspection for your car on 9 Dec 2026 at 15:58 IST.\n\nTheir orders in the ledger (id | day | item | seller | order number | status):\n(none)\n\n'
  const r = await reading(['Recent email (newest first):', '- 2026-12-10T02:30:00.000Z | Insurer <noreply@insurer.example> | Reminder: Complete Your Quick Pre Inspection | Your car pre-inspection is still pending. Complete it in the app so that your renewed policy can start. | #1'].join('\n'), head)
  assert.equal(r.deadlines?.length, 1, JSON.stringify(r))
  assert.deepEqual([r.deadlines![0]!.by, r.deadlines![0]!.mail, r.deadlines![0]!.about_them], ['2026-12-24', 1, true])
  assert.match(r.deadlines![0]!.what, /inspection/i)
})
