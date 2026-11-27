// Calls in the app: OpenAI's call webhook, Twilio's voice webhook, WhatsApp
// calls from the gateway, and the Concierge tool.
import { route, json } from '../server.ts'
import { config } from '../config.ts'
import { verifyStandardWebhook, verifyTwilio } from '../gateway/verify.ts'
import { addMainTools } from '../agent/turn.ts'
import { callBusiness, callCountries, callPerson, callable, onIncomingSip, onWhatsAppCall, ringing, sipUri } from './calls.ts'
import { users } from '../db/repo.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { channels } from '../gateway/channels.ts'
import { orm } from '../db/pool.ts'
import { featureAccess } from '../db/schema.ts'
import { and, eq } from 'drizzle-orm'
import type { User } from '../db/repo.ts'

route('POST', '/api/webhooks/openai', async (req, res, { raw }) => {
  const secret = process.env.OPENAI_WEBHOOK_SECRET
  const h = { id: String(req.headers['webhook-id'] ?? ''), timestamp: String(req.headers['webhook-timestamp'] ?? ''), signature: String(req.headers['webhook-signature'] ?? '') }
  if (!secret || secret === 'REPLACE_ME' || !verifyStandardWebhook(raw, h, secret)) return json(res, 401, { error: 'bad signature' })
  json(res, 200, { ok: true })
  const ev = JSON.parse(raw) as { type: string; data: { call_id: string; sip_headers?: Array<{ name: string; value: string }> } }
  if (ev.type === 'realtime.call.incoming') void onIncomingSip(ev.data).catch((e) => console.error('[call]', e))
})

/** Someone calls the Twilio number: bridge to the voice model over SIP, with the caller's number. */
route('POST', '/api/webhooks/twilio/voice', async (req, res, { raw }) => {
  const form = Object.fromEntries(new URLSearchParams(raw)) as Record<string, string>
  const url = `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/voice`
  if (!config.twilio.token || !verifyTwilio(url, form, req.headers['x-twilio-signature'] as string, config.twilio.token)) return json(res, 401, { error: 'bad signature' })
  res.writeHead(200, { 'content-type': 'text/xml' })
  const from = (form.From ?? '').trim()
  const u = from ? await users.byPhone(from) : undefined
  // Only people with an account are put through. Anyone else hears where to start, and it costs a few seconds.
  if (!u || u.status !== 'active') return void res.end('<Response><Say>This number is for people who use Impulse. To get started, visit impulse dot you.</Say><Hangup/></Response>')
  if (!(await allow(`call:in:${u.id}`, ceilings.callsInPerPersonPerDay(), windows.DAY))) return void res.end('<Response><Reject reason="busy"/></Response>')
  // The phone network vouches for some caller IDs (full attestation); others can be faked, and such a caller is told nothing private.
  const verified = form.StirVerstat === 'TN-Validation-Passed-A' || process.env.IMPULSE_CALL_TRUST_CALLER_ID === '1'
  const sip = sipUri({ 'X-Impulse-Call': await ringing(u, from, verified) }).replace(/&/g, '&amp;')
  res.end(`<Response><Dial><Sip>${sip}</Sip></Dial></Response>`)
})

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
    description: 'Phone the person, only for something urgent that can\'t wait for a text (a flight cancelled an hour before boarding, a fraud alert, someone needs them now). Never for routine updates.',
    input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'], additionalProperties: false },
    async run(i) {
      if (!callable(user.phone)) return `Impulse can't phone their number yet (it can call numbers starting ${callCountries().join(', ')}); send an urgent message instead.`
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
