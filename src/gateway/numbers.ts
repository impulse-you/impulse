// The addresses people text Impulse at: the WhatsApp chat number, the
// Telegram bot and the iMessage line. Looked up from the providers once,
// overridable by env (WHATSAPP_DISPLAY_NUMBER, TELEGRAM_BOT_USERNAME,
// LINQ_NUMBER).
import { config } from '../config.ts'
import { channels } from './channels.ts'

const env = (name: string) => { const v = process.env[name]; return v && v !== 'REPLACE_ME' ? v : undefined }

let cached: Promise<Numbers> | undefined

export interface Numbers {
  whatsapp?: string
  telegram?: string
  imessage?: string
  /** The number to phone Impulse on, when live calls are set up. */
  call?: string
}

async function lookup(): Promise<Numbers> {
  const out: Numbers = {}
  out.whatsapp = env('WHATSAPP_DISPLAY_NUMBER')
  if (!out.whatsapp && config.whatsapp.token && config.whatsapp.phoneNumberId) {
    const r = await fetch(`https://graph.facebook.com/v23.0/${config.whatsapp.phoneNumberId}?fields=display_phone_number`, { headers: { authorization: `Bearer ${config.whatsapp.token}` } }).catch(() => undefined)
    const d = r?.ok ? ((await r.json()) as { display_phone_number?: string }) : undefined
    if (d?.display_phone_number) out.whatsapp = '+' + d.display_phone_number.replace(/\D/g, '')
  }
  out.telegram = env('TELEGRAM_BOT_USERNAME')
  if (!out.telegram && channels().telegram) {
    const me = await channels().telegram!.call('getMe', {}).catch(() => undefined)
    if (me?.username) out.telegram = me.username
  }
  out.imessage = env('LINQ_NUMBER')
  if (!out.imessage && channels().linq) {
    const d = await channels().linq!.call('GET', '/phone_numbers').catch(() => undefined)
    const line = (d?.phone_numbers as Array<{ phone_number: string; line_status: string; line_type: string }> | undefined)?.find((n) => n.line_status === 'ACTIVE' && n.line_type === 'iMessage')
    if (line) out.imessage = line.phone_number
  }
  const call = callNumber()
  if (call) out.call = call
  return out
}

/** The number to phone Impulse on, once live calls are set up (the phone number, the voice project and its call webhook). */
export function callNumber(): string | undefined {
  const set = (v: string | undefined) => !!v && v !== 'REPLACE_ME'
  return set(config.twilio.from) && set(config.twilio.token) && set(config.openaiProject) && set(process.env.OPENAI_WEBHOOK_SECRET) ? config.twilio.from! : undefined
}

export function numbers(): Promise<Numbers> {
  cached ??= lookup().catch((e) => {
    cached = undefined
    throw e
  })
  return cached
}

/** The deep link that opens a chat with Impulse with a first message typed (R1.6). */
export function chatLink(channel: 'whatsapp' | 'telegram' | 'imessage', n: Numbers, startToken?: string): string | undefined {
  const hello = encodeURIComponent('Hey Impulse!')
  if (channel === 'whatsapp' && n.whatsapp) return `https://wa.me/${n.whatsapp.replace(/\D/g, '')}?text=${hello}`
  if (channel === 'telegram' && n.telegram) return `https://t.me/${n.telegram}${startToken ? `?start=${startToken}` : ''}`
  if (channel === 'imessage' && n.imessage) return `sms:${n.imessage}&body=${hello}`
  return undefined
}
