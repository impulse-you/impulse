// Notifications to the Android app (issue #348), through Firebase Cloud Messaging. One of the two ways push.ts
// reaches a device: a browser by web push, a phone with the app by this. Firebase costs nothing to send through,
// so there is nothing to pay while nobody uses it.
//
// The message carries a title and words for the phone to show (Android shows it itself, even with the app closed),
// a tag so the same chat's next message replaces this one on the lock screen, and where a tap opens. What it says
// has already been through the rule that keeps private matters off a lock screen (agent/discreet.ts).
//
// A call that fails for a moment (Firebase busy, or asking us to slow down) is tried again a couple of times with a
// short, uneven wait, and then given up: the message is in the chat either way, and the outbox sends it by the
// person's next app when no device took it (gateway/adapters/app.ts Unalerted).
import { config } from '../config.ts'
import { accessToken, forgetTokens, serviceAccount } from '../gcp.ts'
import { fetchWith } from '../http.ts'
import { alertOwner } from '../safety/alerts.ts'
import { pushSent } from '../metrics.ts'

/** The channel on the phone these arrive in. The app makes it with the same id (mobile/src/lib/notify.ts). */
export const CHANNEL = 'messages'
/** How long Firebase keeps trying a phone that is off or out of reach, as web push does. */
const TTL_S = 24 * 3600
/** Tries for one notification, the first included. */
const TRIES = 3
const retryMs = () => Number(process.env.IMPULSE_FCM_RETRY_MS) || 500

export const fcmOn = () => !!config.fcm.serviceAccountKey
/** Forgets the access token (a test that changes the key). */
export const forgetFcmToken = forgetTokens

export interface PhoneNote { title: string; body: string; tag?: string; url?: string }

/** What the phone's row should become after a send: it took the message, it is gone for good, or this one failed. */
export type Sent = 'sent' | 'gone' | 'failed'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/**
 * Sends one notification to one phone. Answers 'gone' only when Firebase says the token is no longer registered
 * (the app was removed, or its data cleared): a message Firebase refuses as badly made is our fault, not the
 * phone's, and must never cost anyone their notifications.
 */
export async function sendToPhone(token: string, n: PhoneNote): Promise<Sent> {
  const key = config.fcm.serviceAccountKey
  if (!key) return 'failed'
  const project = config.fcm.projectId ?? serviceAccount(key).project_id
  const message = {
    token,
    notification: { title: n.title, body: n.body },
    android: { priority: 'HIGH', ttl: `${TTL_S}s`, notification: { ...(n.tag ? { tag: n.tag } : {}), channel_id: CHANNEL } },
    // Firebase takes only strings here.
    data: { url: n.url ?? '/chat' },
  }
  for (let attempt = 1; ; attempt++) {
    let status = 0
    let wait: number | undefined
    try {
      const r = await fetchWith('fcm', `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`, {
        method: 'POST',
        headers: { authorization: `Bearer ${await accessToken(key)}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message }),
      })
      status = r.status
      if (r.ok) {
        pushSent.inc({ service: 'fcm', result: 'ok' })
        return 'sent'
      }
      const after = Number(r.headers.get('retry-after'))
      if (Number.isFinite(after) && r.headers.get('retry-after') !== null) wait = Math.min(after, 5) * 1000
      const detail = (await r.json().catch(() => ({}))) as { error?: { details?: Array<{ errorCode?: string }> } }
      if (status === 404 || detail.error?.details?.some((d) => d.errorCode === 'UNREGISTERED')) {
        pushSent.inc({ service: 'fcm', result: 'gone' })
        return 'gone'
      }
      // Our key is refused: no phone is getting anything until it is put right.
      if (status === 401 || status === 403) {
        forgetTokens()
        void alertOwner('push:fcm', `Firebase refused Impulse's key (${status}), so the Android app is getting no notifications. Check FCM_SERVICE_ACCOUNT_KEY and that the account may send in the Firebase project.`)
      }
    } catch (e) {
      console.warn('[push] fcm', String(e).slice(0, 160))
    }
    // Only what may pass by itself is tried again: Firebase busy or down, a slow-down, or no answer at all.
    const passing = status === 0 || status === 429 || status >= 500
    if (!passing || attempt >= TRIES) {
      pushSent.inc({ service: 'fcm', result: status ? String(status) : 'network' })
      return 'failed'
    }
    await sleep(wait ?? retryMs() * attempt * (0.5 + Math.random()))
  }
}
