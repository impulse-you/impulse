// Writing an email or a message for the person. Impulse drafts it; nothing goes in their name without their tap on
// the card (rules/gate.ts). Until a mail account is connected, the tap opens the phone's own mail or messages app with
// the draft filled in, and the person presses send there themselves.
import { Linking } from 'react-native'
import { askJson } from '../model/ask'
import { theModel } from '../model'
import { ModelError } from '../model/types'
import { messages, type Task } from '../db/repo'
import { askYes, onYes } from '../rules/gate'
import { fit, roomFor } from '../engine/budget'
import { gather } from '../engine/context'
import { VOICE } from '../engine/prompts'
import { tidy } from '../engine/skills'
import { emitLive } from '@/lib/live'
import type { WorkerResult } from './runner'

const DRAFT_RULE = `Write the email or message they asked for, in their voice, ready to send: who it is to (a name, an email address or a phone number, as they gave it), a subject for an email, and the body. Warm, plain and short unless they asked otherwise. Never invent facts they did not give. Answer in JSON.`
const DRAFT_SCHEMA = {
  type: 'object',
  properties: { channel: { type: 'string', enum: ['email', 'message'] }, to: { type: 'string', maxLength: 120 }, subject: { type: 'string', maxLength: 150 }, body: { type: 'string', maxLength: 3000 } },
  required: ['channel', 'to', 'body'],
  additionalProperties: false,
}

/** Who a draft goes to, found among the person's contacts (connect/phone.ts registers the lookup). */
type Find = (name: string) => Promise<{ email?: string; phone?: string } | undefined>
let find: Find = async () => undefined
export function findRecipientWith(f: Find) {
  find = f
}

/** How a draft is sent from a connected mail account (connect/google.ts registers it). */
type Send = { can: () => Promise<boolean>; send: (d: { to: string; subject: string; body: string }) => Promise<string> }
let sendMail: Send | undefined
export function sendMailWith(f: Send | undefined) {
  sendMail = f
}

export async function mailWorker(t: Task): Promise<WorkerResult | { waiting: string }> {
  const model = await theModel()
  if (!model) throw new ModelError('unavailable', 'The model is not ready yet.')
  const g = await gather(t.goal, { recent: 2 })
  const d = await askJson<{ channel: 'email' | 'message'; to: string; subject?: string; body: string }>(model, {
    system: `${VOICE}\n\n${DRAFT_RULE}`,
    prompt: fit([...g.parts.slice(0, 3), { title: 'What they asked for', text: t.goal, max: 3000, keep: true }], roomFor(model.window, 900)),
    schema: DRAFT_SCHEMA,
    maxTokens: 900,
    lane: 'work',
  })
  const body = tidy(d.body)
  const known = /@|\+?\d[\d\s-]{6,}/.test(d.to) ? undefined : await find(d.to)
  const address = d.channel === 'email' ? (d.to.includes('@') ? d.to : known?.email) : /\d{6,}/.test(d.to.replace(/\D/g, '')) ? d.to : known?.phone
  const viaAccount = d.channel === 'email' && !!address && !!sendMail && (await sendMail.can())
  const text = `${d.channel === 'email' ? `To ${address ?? d.to}${d.subject ? `\nSubject: ${d.subject}` : ''}` : `To ${address ?? d.to}`}\n\n${body}`
  const q = await askYes({
    kind: viaAccount ? 'send_mail' : 'compose',
    text: viaAccount ? `Send this email to ${address}?` : d.channel === 'email' ? 'Open this in your mail app to send?' : 'Open this in your messages to send?',
    yes: viaAccount ? 'Send' : 'Open to send',
    args: { channel: d.channel, to: address ?? '', subject: d.subject ?? '', body },
    taskId: t.id,
  })
  await messages.add({ sender: 'impulse', text: `Here's the draft.\n\n${text}`, card: { kind: 'choice', question: q } })
  emitLive({ t: 'thread', id: 'impulse' })
  return { result: viaAccount ? 'The draft is ready for your yes in the chat.' : 'The draft is ready. Tap to open it and send it yourself.' }
}

onYes('compose', async (a) => {
  const to = encodeURIComponent(String(a.to ?? ''))
  const url = a.channel === 'email'
    ? `mailto:${to}?subject=${encodeURIComponent(String(a.subject ?? ''))}&body=${encodeURIComponent(String(a.body ?? ''))}`
    : `sms:${String(a.to ?? '').replace(/[^\d+]/g, '')}?body=${encodeURIComponent(String(a.body ?? ''))}`
  await Linking.openURL(url).catch(() => undefined)
  return 'Opened. Press send there when it looks right.'
})

onYes('send_mail', async (a) => {
  if (!sendMail || !(await sendMail.can())) return 'Your mail account is no longer connected, so nothing was sent.'
  return sendMail.send({ to: String(a.to), subject: String(a.subject ?? ''), body: String(a.body ?? '') })
})
