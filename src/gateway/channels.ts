// The live channel adapters, built from configuration. A channel whose keys
// are missing is simply absent.
import { config } from '../config.ts'
import type { Channel, ChannelKind } from './types.ts'
import { WhatsAppChannel } from './adapters/whatsapp.ts'
import { TelegramChannel } from './adapters/telegram.ts'
import { TwilioChannel } from './adapters/twilio.ts'
import { LinqChannel } from './adapters/linq.ts'
import { EmailChannel } from './adapters/email.ts'
import { AppChannel } from './adapters/app.ts'

export interface Channels {
  get(kind: ChannelKind, opts?: { emailFrom?: string }): Channel | undefined
  whatsapp?: WhatsAppChannel
  whatsappSignin?: WhatsAppChannel
  telegram?: TelegramChannel
  sms?: TwilioChannel
  linq?: LinqChannel
  app?: AppChannel
}

let live: Channels | undefined

export function channels(): Channels {
  if (live) return live
  const wa = config.whatsapp
  const whatsapp = wa.token && wa.phoneNumberId ? new WhatsAppChannel({ token: wa.token, phoneNumberId: wa.phoneNumberId }) : undefined
  const whatsappSignin = wa.token && wa.signinPhoneNumberId ? new WhatsAppChannel({ token: wa.token, phoneNumberId: wa.signinPhoneNumberId }) : undefined
  const telegram = config.telegram.token ? new TelegramChannel(config.telegram.token) : undefined
  const t = config.twilio
  // Twilio reports a text that failed after it was taken to the status webhook (server.ts), so it can go another way.
  const sms = t.sid && t.token && t.from ? new TwilioChannel({ sid: t.sid, token: t.token, from: t.from, statusCallback: `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/twilio/status` }) : undefined
  const linq = config.linq.key ? new LinqChannel(config.linq.key) : undefined
  // The app's own chat needs no keys: it is always there.
  const app = new AppChannel()
  live = {
    whatsapp, whatsappSignin, telegram, sms, linq, app,
    get(kind, opts) {
      switch (kind) {
        case 'whatsapp': return whatsapp
        case 'telegram': return telegram
        case 'sms': return sms
        case 'imessage': return linq
        case 'app': return app
        case 'email': return config.resend.key && opts?.emailFrom ? new EmailChannel(config.resend.key, opts.emailFrom) : undefined
      }
    },
  }
  return live
}

/** Tests replace the live channels with fakes. */
export function setChannels(c: Channels | undefined) {
  live = c
}
