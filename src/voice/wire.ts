// Calls in the app: the phone provider's voice webhook and audio stream,
// WhatsApp calls from the gateway, and the Concierge tool.
import { route, json, socket } from '../server.ts'
import { config } from '../config.ts'
import { verifyTwilio } from '../gateway/verify.ts'
import { addMainTools, afterReply } from '../agent/turn.ts'
import { STATUS_PATH, STREAM_PATH, callBusiness, callStatusReported, closeStaleCalls, statusCallback, callCountries, callPerson, callTime, callable, canPhone, resetTime, onWhatsAppCall, relay, ringing, streamTwiml, callsOverWhatsApp } from './calls.ts'
import { identities, messages, users } from '../db/repo.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { channels } from '../gateway/channels.ts'
import { orm } from '../db/pool.ts'
import { calls, featureAccess, messages as messagesTable } from '../db/schema.ts'
import { and, eq, gt, or, sql } from 'drizzle-orm'
import type { User } from '../db/repo.ts'
import { fetchWith } from '../http.ts'
import { onTick } from '../ticks.ts'

/** The SIP address WhatsApp calls are sent to (its id at the phone provider), when that route is set up. */
const WA_SIP_DOMAIN = () => { const v = process.env.TWILIO_WA_SIP_DOMAIN_SID; return v && v !== 'REPLACE_ME' ? v : undefined }

/** Someone calls the phone number, or rings Impulse on WhatsApp: their audio is streamed to our server, which relays it to the voice model. */
route('POST', '/api/webhooks/twilio/voice', async (req, res, { raw }) => {
  const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>
  const url = `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/voice`
  if (!config.twilio.token || !verifyTwilio(url, form, req.headers['x-twilio-signature'] as string, config.twilio.token)) return json(res, 401, { error: 'bad signature' })
  res.writeHead(200, { 'content-type': 'text/xml' })
  // A WhatsApp call reaches us through the phone provider too: Meta sends it to a SIP address of ours that
  // accepts calls only with Meta's own credentials, so the caller it names is the WhatsApp account that rang.
  const viaWhatsApp = !!WA_SIP_DOMAIN() && form.SipDomainSid === WA_SIP_DOMAIN()
  const header = (name: string) => Object.entries(form).find(([k]) => k.toLowerCase() === `sipheader_${name}`)?.[1]
  let from = (form.From ?? '').trim()
  let u = !viaWhatsApp && from ? await users.byPhone(from) : undefined
  if (viaWhatsApp) {
    // "sip:+12195550714@wa.meta.vc", or a WhatsApp user id for someone who goes by a username.
    const who = from.match(/^sips?:([^@;]+)@/)?.[1] ?? ''
    const phone = /^\+?\d{7,15}$/.test(who) ? `+${who.replace(/^\+/, '')}` : undefined
    const bsuid = header('x-wa-meta-user-id') ?? (phone ? undefined : who || undefined)
    const id = await identities.find('whatsapp', phone, bsuid)
    u = id ? await users.byId(id.userId) : phone ? await users.byPhone(phone) : undefined
    from = phone ?? bsuid ?? ''
  }
  // Only people with an account are put through. Anyone else hears where to start, and it costs a few seconds.
  if (!u || u.status !== 'active') {
    // Answering costs a few seconds of call time each, so a flood of calls from unknown numbers is turned
    // away past a ceiling (free on the phone network). A WhatsApp call is always answered: WhatsApp counts
    // unanswered calls against the number, and such calls cost the caller nothing to make either way.
    const within = viaWhatsApp || ((await allow(`call:stranger:${from || 'unknown'}`, ceilings.strangerCallsPerCallerPerDay(), windows.DAY)) && (await allow('call:stranger:all', ceilings.strangerCallsPerDay(), windows.DAY)))
    return void res.end(within ? '<Response><Say>This number is for people who use Impulse. To get started, visit impulse dot you.</Say><Hangup/></Response>' : '<Response><Reject reason="busy"/></Response>')
  }
  if (!(await allow(`call:in:${u.id}`, ceilings.callsInPerPersonPerDay(), windows.DAY))) {
    // Too many calls from them today. A phone call is turned away, which costs nothing. A WhatsApp call is
    // answered with a sentence instead: WhatsApp counts calls a business does not pick up, warns it, and then
    // hides the call button on its number.
    return void res.end(viaWhatsApp ? '<Response><Say>You have reached today\'s limit of calls with Impulse. You can still message me.</Say><Hangup/></Response>' : '<Response><Reject reason="busy"/></Response>')
  }
  // The daily calling allowance, like the one for chat: past it they are told when it resets, and can still message.
  const time = await callTime(u)
  if (time.over) return void res.end(`<Response><Say>You have used today's ${time.allowance} minutes of calls with Impulse. They reset at ${resetTime(time.resetsAt, u.timeZone)}. You can still message me.</Say><Hangup/></Response>`)
  // The phone network vouches for some caller IDs (full attestation); others can be faked, and such a caller is told nothing private.
  const verified = viaWhatsApp || form.StirVerstat === 'TN-Validation-Passed-A' || process.env.IMPULSE_CALL_TRUST_CALLER_ID === '1'
  res.end(streamTwiml(await ringing(u, from, verified, viaWhatsApp ? 'whatsapp' : 'pstn')))
})

/** The phone provider says how a call Impulse placed ended; one that never connected is reported to the person's agent. */
route('POST', `${STATUS_PATH}/:id`, async (req, res, { raw, params }) => {
  const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>
  const id = String(params.id ?? '')
  if (!config.twilio.token || !verifyTwilio(statusCallback(id), form, req.headers['x-twilio-signature'] as string, config.twilio.token)) return json(res, 401, { error: 'bad signature' })
  await callStatusReported(id, String(form.CallStatus ?? ''))
  json(res, 200, {})
})

/**
 * Calling Impulse from the app (issue #172, part 5). The signed-in person is the caller, so they are trusted
 * as one the phone network vouches for. The same limits as a phone call apply; the answer is the id the
 * app's socket names in its first message, as a phone provider's stream does.
 *
 * With `to`, the call is to a trusted person's Impulse (issue #359). The two must trust each other now, with
 * neither paused, and the other account open. The minutes are the caller's own. A pair has a day's ceiling on
 * calls, and so has what one person's Impulse takes from everyone: nobody is rung without end by one contact.
 */
route('POST', '/api/call', async (_req, res, ctx) => {
  const u = ctx.user
  if (!u) return json(res, 401, { error: 'Please sign in.' })
  if (u.status !== 'active') return json(res, 403, { error: 'Calls open when your spot on the waitlist does.' })
  const to = (() => {
    try {
      const v = (JSON.parse(ctx.raw || '{}') as { to?: unknown }).to
      return typeof v === 'string' && v ? v : undefined
    } catch {
      return undefined
    }
  })()
  let other: User | undefined
  if (to !== undefined) {
    if (to === u.id) return json(res, 400, { error: 'To call your own Impulse, call it without naming anyone.' })
    const { canTalk } = await import('../people/people.ts')
    other = await users.byId(to)
    // One answer whatever the reason, so it says nothing about who is on Impulse or who paused what.
    if (!other || other.status !== 'active' || !(await canTalk(u, other))) return json(res, 403, { error: 'You can call the Impulse of someone only while you trust each other and neither of you has paused trusted people.' })
  }
  const whose = other ? `${other.name?.split(' ')[0] ?? 'their'}${other.name ? "'s" : ''} Impulse` : 'Impulse'
  const time = await callTime(u)
  if (time.over) return json(res, 429, { error: `You have used today's ${time.allowance} minutes of calls. They reset at ${resetTime(time.resetsAt, u.timeZone)}. You can still message.` })
  // One call in the app at a time, whoever's Impulse it is to. A call that never connected stops counting after a
  // minute (its socket claims it within a second or two); one left open, after the call ceiling.
  const now = Date.now()
  const [open] = await orm().select({ id: calls.id }).from(calls).where(and(eq(calls.userId, u.id), eq(calls.medium, 'app'),
    or(and(eq(calls.status, 'ringing'), gt(calls.startedAt, new Date(now - 60_000))), and(eq(calls.status, 'connected'), gt(calls.startedAt, new Date(now - ceilings.callMinutes() * 60_000)))))).limit(1)
  if (open) return json(res, 409, { error: 'You are already on a call.' })
  if (other) {
    if (!(await allow(`call:contact:${u.id}:${other.id}`, ceilings.contactCallsPerPairPerDay(), windows.DAY))) return json(res, 429, { error: `You have reached today's limit of calls to ${whose}. You can still message your own Impulse.` })
    if (!(await allow(`call:contact:in:${other.id}`, ceilings.contactCallsInPerPersonPerDay(), windows.DAY))) return json(res, 429, { error: `${whose[0]!.toUpperCase()}${whose.slice(1)} has taken all the calls it can today. Try again tomorrow.` })
    // It says whose Impulse the call is to, so a client can tell a server that did not understand the question.
    return json(res, 200, { id: await ringing(u, u.id, true, 'app', other.id), to: other.id })
  }
  if (!(await allow(`call:in:${u.id}`, ceilings.callsInPerPersonPerDay(), windows.DAY))) return json(res, 429, { error: "You have reached today's limit of calls with Impulse. You can still message." })
  json(res, 200, { id: await ringing(u, u.id, true, 'app'), to: null })
})

// Calls whose copy died mid-call are closed about two minutes after their last heartbeat (calls.ts).
onTick('stale-calls', 60_000, () => closeStaleCalls())

/** The audio of a phone call, both ways. It is claimed by the call id the provider was given, once. */
socket(STREAM_PATH, (ws) => void relay(ws).catch((e) => console.error('[voice] relay', e)))

/** A WhatsApp call (from the gateway): only people with an account are answered. */
export async function whatsappCall(callId: string, sdp: string | undefined, user: User | undefined) {
  const wa = channels().whatsapp
  if (!wa) return
  if (!user || user.status !== 'active' || !sdp) return wa.rejectCall(callId)
  await onWhatsAppCall(user, callId, sdp, (answer) => wa.acceptCall(callId, answer)).catch(async (e) => {
    console.error('[whatsapp call]', e)
    await wa.rejectCall(callId)
  })
}

/** Calling businesses is open to everyone unless IMPULSE_CONCIERGE_OPEN=0, when it is given person by person. */
async function conciergeOpen(u: User): Promise<boolean> {
  if (process.env.IMPULSE_CONCIERGE_OPEN !== '0') return true
  const [f] = await orm().select().from(featureAccess).where(and(eq(featureAccess.userId, u.id), eq(featureAccess.feature, 'concierge'), eq(featureAccess.status, 'enabled')))
  return !!f
}

addMainTools((user, state) => [
  {
    name: 'call_person',
    description: 'Phone the person (on WhatsApp when they use it, otherwise their phone number), only for something urgent that can\'t wait for a text (a flight cancelled an hour before boarding, a fraud alert, someone needs them now). Never for routine updates.',
    input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'], additionalProperties: false },
    async run(i) {
      if (!(await canPhone(user))) return `Impulse can't phone them yet (it rings numbers starting ${callCountries().join(', ')}${callsOverWhatsApp() ? ', or people on WhatsApp once they allow it' : ''}); send an urgent message instead.`
      return `Calling them (call ${await callPerson(user, String(i.reason))}).`
    },
  },
  {
    name: 'call_business',
    description: 'Concierge: have an AI voice call a business when something can only be done by phone (a hotel or restaurant that takes bookings by phone, a barber, a dentist\'s cancellation list, a cable company). It says it is an AI assistant calling for the person. React 📞 to the person\'s message while it runs. Give the goal and exactly what may be agreed (times, party size, budget). The result comes back as a finished task.',
    input_schema: { type: 'object', properties: { phone: { type: 'string', description: 'E.164, e.g. +14155550123' }, purpose: { type: 'string' }, details: { type: 'string' }, reply_to: { type: 'string' } }, required: ['phone', 'purpose', 'details'], additionalProperties: false },
    async run(i) {
      const phone = String(i.phone)
      if (!callable(phone)) return `Impulse can't dial that number (it calls full international numbers starting ${callCountries().join(', ')}). Give the person a short script for the call and offer a reminder when the business opens.`
      if (!(await conciergeOpen(user))) return 'The person does not have Concierge yet (early access). Give them a short script for the call, offer a reminder when the business opens, and offer to add them to the Concierge early-access list.'
      const id = await callBusiness(user, phone, String(i.purpose), String(i.details), i.reply_to ? String(i.reply_to) : null)
      state.sent += 0
      return `Calling now (call ${id}); you'll get the result as a finished task.`
    },
  },
])

/**
 * WhatsApp only lets a business ring someone who has allowed it. After Impulse first answers someone on
 * WhatsApp it asks: WhatsApp shows them the choice (always, for a week, or not now) inside the chat. Until
 * they allow calls for good it asks again after a later reply, at widening intervals, never out of the blue.
 */
/** Days to wait before asking again, given how many times they have been asked: 7, then 15, then 30 each time. */
export const askAgainAfterDays = (timesAsked: number) => (timesAsked <= 1 ? 7 : timesAsked === 2 ? 15 : 30)

export async function askCallPermission(user: User, channel: string | undefined, now = new Date()): Promise<boolean> {
  // Only needed when Impulse places calls over WhatsApp, which it does not unless switched on.
  if (!callsOverWhatsApp()) return false
  const wa = config.whatsapp
  if (channel !== 'whatsapp' || !wa.token || !wa.phoneNumberId || !process.env.WHATSAPP_SIP_PASSWORD || !process.env.TWILIO_WA_SIP_DOMAIN_SID) return false
  const to = (await identities.forUser(user.id)).find((i) => i.channel === 'whatsapp' && /^\+\d{7,15}$/.test(i.externalId))?.externalId
  if (!to) return false
  // Asked again while they have not said yes for good, less and less often: a week after the first time,
  // fifteen days after the second, then every thirty days.
  const [past] = await orm().select({ n: sql<number>`count(*)`, last: sql<Date | null>`max(${messagesTable.createdAt})`.mapWith(messagesTable.createdAt) }).from(messagesTable).where(and(eq(messagesTable.userId, user.id), sql`${messagesTable.meta}->>'notice' = 'call_permission'`))
  const times = Number(past?.n ?? 0)
  if (times > 0 && past?.last && now.getTime() - new Date(past.last).getTime() < askAgainAfterDays(times) * 86400_000) return false
  const h = { authorization: `Bearer ${wa.token}`, 'content-type': 'application/json' }
  // Not if they have already said yes for good, or if WhatsApp would refuse the request (it rations them).
  const state = (await (await fetchWith('whatsapp', `https://graph.facebook.com/v23.0/${wa.phoneNumberId}/call_permissions?user_wa_id=${to.slice(1)}`, { headers: h })).json().catch(() => ({}))) as { permission?: { status?: string }; actions?: Array<{ action_name: string; can_perform_action: boolean }> }
  if (state.permission?.status === 'permanent' || !state.actions?.find((a) => a.action_name === 'send_call_permission_request')?.can_perform_action) return false
  const text = 'May I call you on WhatsApp when something is urgent, like a flight change or a reminder you asked for?'
  const r = await fetchWith('whatsapp', `https://graph.facebook.com/v23.0/${wa.phoneNumberId}/messages`, {
    method: 'POST',
    headers: h,
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: to.slice(1), type: 'interactive', interactive: { type: 'call_permission_request', action: { name: 'call_permission_request' }, body: { text } } }),
  })
  const sent = (await r.json().catch(() => ({}))) as { messages?: Array<{ id: string }> }
  if (!r.ok || !sent.messages?.[0]) return false
  await messages.add({ userId: user.id, groupId: null, channel: 'whatsapp', direction: 'out', providerId: sent.messages[0].id, replyTo: null, kind: 'text', body: text, meta: { origin: 'reply', notice: 'call_permission' }, taskId: null })
  return true
}
afterReply((user, channel) => askCallPermission(user, channel).then(() => undefined))
