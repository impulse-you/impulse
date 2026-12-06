// The addresses people text Impulse at: the WhatsApp chat number, the
// Telegram bot and the iMessage line. Each can be set outright
// (WHATSAPP_DISPLAY_NUMBER, TELEGRAM_BOT_USERNAME, LINQ_NUMBER); one that is
// not set is asked of its provider.
//
// A page must never wait on a provider. The three are asked at once, each
// with a time limit, when the server starts. What was found is kept for the
// life of the process; one that could not be found is asked for again in the
// background a few minutes later, while callers get what is known so far.
import { config } from '../config.ts'
import { channels } from './channels.ts'
import { fetchWith } from '../http.ts'
import { messages } from '../db/repo.ts'

const env = (name: string) => { const v = process.env[name]; return v && v !== 'REPLACE_ME' ? v : undefined }

export interface Numbers {
  whatsapp?: string
  telegram?: string
  imessage?: string
  /** The number to phone Impulse on, when live calls are set up. */
  call?: string
}

/**
 * The Messages line is a shared trial line while LINQ_SHARED_LINE=1. Such a line passes on texts only from
 * numbers its owner has added to it by hand; anyone else sees "Delivered" and Impulse never hears of it. One
 * person texted that number from her phone and got silence. So while the line is shared, a person is told the
 * Messages number only once a text of theirs has actually arrived on it. On a line of Impulse's own, everyone is.
 */
export const sharedLine = () => process.env.LINQ_SHARED_LINE === '1'

/**
 * Whether a text of theirs has arrived on the Messages line, as numbersFor needs it. Asked only on a shared line,
 * and only of someone with an iMessage identity: for anyone else nothing is read. An identity is made when their
 * first text arrives (gateway/inbound.ts), and also when they pick iMessage to start (server.ts /api/me/channel)
 * before any text, so having one does not mean they texted: the read of their last iMessage is what says so,
 * served by messages_user_channel_direction (it once walked the whole history of someone who never sent one).
 */
export async function textedMessagesLine(userId: string, ids: ReadonlyArray<{ channel: string }>): Promise<boolean> {
  if (!sharedLine() || !ids.some((i) => i.channel === 'imessage')) return false
  return !!(await messages.lastInboundAt(userId, 'imessage').catch(() => undefined))
}

/** The numbers to show one person: all of them, less the Messages number where texting it would reach nobody. */
export function numbersFor(all: Numbers, hasTextedOnIt: boolean): Numbers {
  if (!sharedLine() || hasTextedOnIt || !all.imessage) return all
  const { imessage: _withheld, ...rest } = all
  return rest
}

/** How long one provider is given to answer, and how soon a missing answer is asked for again. */
export const patience = { lookupMs: 3000, retryMs: 5 * 60_000 }

const within = <T>(p: Promise<T>, ms = patience.lookupMs): Promise<T | undefined> =>
  Promise.race([
    p.catch(() => undefined),
    new Promise<undefined>((r) => {
      const t = setTimeout(r, ms)
      ;(t as { unref?: () => void }).unref?.()
    }),
  ])

/** What each provider is asked. Tests stand in for these. */
export const providers = {
  async whatsapp(): Promise<string | undefined> {
    if (!config.whatsapp.token || !config.whatsapp.phoneNumberId) return undefined
    const r = await fetchWith('whatsapp', `https://graph.facebook.com/v23.0/${config.whatsapp.phoneNumberId}?fields=display_phone_number`, { headers: { authorization: `Bearer ${config.whatsapp.token}` }, timeoutMs: patience.lookupMs })
    const d = r.ok ? ((await r.json()) as { display_phone_number?: string }) : undefined
    return d?.display_phone_number ? '+' + d.display_phone_number.replace(/\D/g, '') : undefined
  },
  async telegram(): Promise<string | undefined> {
    if (!channels().telegram) return undefined
    const me = await channels().telegram!.call('getMe', {})
    return me?.username || undefined
  },
  async imessage(): Promise<string | undefined> {
    if (!channels().linq) return undefined
    const d = await channels().linq!.call('GET', '/phone_numbers')
    return (d?.phone_numbers as Array<{ phone_number: string; line_status: string; line_type: string }> | undefined)?.find((n) => n.line_status === 'ACTIVE' && n.line_type === 'iMessage')?.phone_number
  },
}

let known: Numbers = {}
let asking: Promise<Numbers> | undefined
let askedAt = 0
let complete = false

async function lookup(): Promise<Numbers> {
  const [whatsapp, telegram, imessage] = await Promise.all([
    env('WHATSAPP_DISPLAY_NUMBER') ?? known.whatsapp ?? within(providers.whatsapp()),
    env('TELEGRAM_BOT_USERNAME') ?? known.telegram ?? within(providers.telegram()),
    env('LINQ_NUMBER') ?? known.imessage ?? within(providers.imessage()),
  ])
  const out: Numbers = {}
  if (whatsapp) out.whatsapp = whatsapp
  if (telegram) out.telegram = telegram
  if (imessage) out.imessage = imessage
  // Whether every channel that is set up has its address. If not, it is asked for again later.
  complete = (!!out.whatsapp || !config.whatsapp.token || !config.whatsapp.phoneNumberId) && (!!out.telegram || !channels().telegram) && (!!out.imessage || !channels().linq)
  known = out
  return withCall(out)
}

function withCall(n: Numbers): Numbers {
  const call = callNumber()
  return call ? { ...n, call } : n
}

/** The number to phone Impulse on, once live calls are set up (the phone number and the voice model's key). */
export function callNumber(): string | undefined {
  const set = (v: string | undefined) => !!v && v !== 'REPLACE_ME'
  return set(config.twilio.from) && set(config.twilio.token) && set(process.env.OPENAI_API_KEY) ? config.twilio.from! : undefined
}

/**
 * Impulse's addresses. The first caller in a process waits for the providers (at most a few seconds, all three at
 * once); everyone after gets the answer from memory. server.ts asks once at start, so in practice nobody waits.
 */
export function numbers(): Promise<Numbers> {
  const now = Date.now()
  if (!asking || (!complete && now - askedAt > patience.retryMs)) {
    const first = !asking
    askedAt = now
    const next = lookup().catch(() => withCall(known))
    // A retry runs in the background: callers keep getting what is known until it finishes.
    if (first) asking = next
    else void next.then(() => { asking = next }, (e) => console.warn('[numbers]', String(e).slice(0, 160)))
  }
  return asking!
}

/** Forgets what was found (tests). */
export function forgetNumbers() {
  known = {}
  asking = undefined
  askedAt = 0
  complete = false
}

/** The deep link that opens a chat with Impulse with a message typed (R1.6): a first hello, or a hotel guide's Book. Telegram takes no text, only a start token. */
export function chatLink(channel: 'whatsapp' | 'telegram' | 'imessage', n: Numbers, startToken?: string, text = 'Hey Impulse!'): string | undefined {
  const hello = encodeURIComponent(text)
  if (channel === 'whatsapp' && n.whatsapp) return `https://wa.me/${n.whatsapp.replace(/\D/g, '')}?text=${hello}`
  if (channel === 'telegram' && n.telegram) return `https://t.me/${n.telegram}${startToken ? `?start=${startToken}` : ''}`
  if (channel === 'imessage' && n.imessage) return `sms:${n.imessage}&body=${hello}`
  return undefined
}
