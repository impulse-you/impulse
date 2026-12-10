// Telling the people who run Impulse that a ceiling is close or has been reached, once a day per ceiling.
// It sends an email, a plain message on a channel they already use, and writes to the log. It never calls a model: the
// thing most worth an alert is the model budget running out.
import { config } from '../config.ts'
import { users } from '../db/repo.ts'
import { allow, windows } from './limits.ts'
import { quietAt } from '../agent/policy.ts'

const admins = () => (process.env.IMPULSE_ADMIN_PHONES ?? '').split(',').map((p) => p.replace(/[^\d+]/g, '')).filter(Boolean)

/**
 * Sends `text` to each admin, at most once per `key` in `every` (a day). Failing to alert never fails the caller.
 *
 * `canWait` is for an alert that asks nothing of the owner tonight (one person's chat refused a message): in the
 * owner's quiet hours it goes to the log and by email, and not to their chat. An alert was once sent at one in the
 * night about a single person who had written to an old number.
 */
export async function alertOwner(key: string, text: string, every = windows.DAY, o: { canWait?: boolean } = {}): Promise<void> {
  try {
    if (!(await allow(`alert:${key}`, 1, every))) return
    console.error(`[alert] ${text}`)
    // By email first: it does not depend on a chat window being open (WhatsApp only lets a business write
    // within a day of the person's last message). IMPULSE_ALERT_EMAIL names who gets it.
    const to = process.env.IMPULSE_ALERT_EMAIL
    if (to && config.resend.key) {
      const { EmailChannel } = await import('../gateway/adapters/email.ts')
      await new EmailChannel(config.resend.key, 'Impulse alerts <alerts@mail.impulse.you>').email(to, `Impulse alert: ${text.slice(0, 80)}`, text).catch((e) => console.error('[alert] email not sent:', String(e).slice(0, 160)))
    }
    const { sendToUser } = await import('../agent/outbox.ts')
    for (const phone of admins()) {
      const u = await users.byPhone(phone)
      if (u && !(o.canWait && quietAt(new Date(), u.timeZone))) await sendToUser(u, { kind: 'text', text: `Impulse alert: ${text}` }, { origin: 'reply', notice: 'alert' }).catch((e) => console.error('[alert] not delivered:', String(e).slice(0, 160)))
    }
  } catch (e) {
    console.error('[alert] failed:', String(e).slice(0, 200))
  }
}
