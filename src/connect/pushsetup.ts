// The one-time Google Cloud setup Gmail push needs (#304), made through Pub/Sub's REST API with Impulse's own service
// account (gcp.ts), so it can be run again safely (scripts/google-push-setup.ts):
// 1. the topic Gmail publishes to (GOOGLE_PUSH_TOPIC);
// 2. Gmail's own publisher, gmail-api-push@system.gserviceaccount.com, given roles/pubsub.publisher on that topic;
// 3. a push subscription that delivers each message to <PUBLIC_URL>/api/webhooks/google/gmail with a token signed as
//    GOOGLE_PUSH_SERVICE_ACCOUNT for GOOGLE_PUSH_AUDIENCE (pubsub.ts checks it).
// What exists already is kept (and the subscription's push settings brought up to date). When the service account
// may not do something, the exact gcloud commands for the owner are printed instead.
import { accessToken, serviceAccount } from '../gcp.ts'
import { fetchWith } from '../http.ts'
import { GMAIL_HOOK } from './push.ts'

const PUBSUB = 'https://pubsub.googleapis.com/v1'
export const GMAIL_PUBLISHER = 'serviceAccount:gmail-api-push@system.gserviceaccount.com'
const PUBLISHER_ROLE = 'roles/pubsub.publisher'

export interface PushSetup {
  /** projects/<project>/topics/<name> */
  topic: string
  /** The push endpoint's public base, PUBLIC_URL. */
  publicUrl: string
  audience: string
  serviceAccount: string
}

export interface Step { what: string; method: string; url: string; body?: unknown }

/** The subscription made for a topic: the topic's own name with "-push", in the same project. */
export function subscriptionOf(topic: string): string {
  const m = /^projects\/([^/]+)\/topics\/([^/]+)$/.exec(topic)
  if (!m) throw new Error(`GOOGLE_PUSH_TOPIC must look like projects/<project>/topics/<name>, not "${topic}".`)
  return `projects/${m[1]}/subscriptions/${m[2]}-push`
}

/** The requests the setup makes, in order (a dry run prints these). */
export function plan(s: PushSetup): Step[] {
  const sub = subscriptionOf(s.topic)
  const pushConfig = { pushEndpoint: `${s.publicUrl.replace(/\/$/, '')}${GMAIL_HOOK}`, oidcToken: { serviceAccountEmail: s.serviceAccount, audience: s.audience } }
  return [
    { what: 'Create the topic', method: 'PUT', url: `${PUBSUB}/${s.topic}`, body: {} },
    { what: `Let Gmail publish to it (${PUBLISHER_ROLE} for ${GMAIL_PUBLISHER})`, method: 'POST', url: `${PUBSUB}/${s.topic}:setIamPolicy` },
    { what: 'Create the push subscription', method: 'PUT', url: `${PUBSUB}/${sub}`, body: { topic: s.topic, pushConfig, ackDeadlineSeconds: 30 } },
    { what: 'Bring its push settings up to date', method: 'POST', url: `${PUBSUB}/${sub}:modifyPushConfig`, body: { pushConfig } },
  ]
}

/** The gcloud commands that do the same, for the owner to run when the service account may not. */
export function gcloudCommands(s: PushSetup): string[] {
  const [, project, , topic] = s.topic.split('/')
  const sub = subscriptionOf(s.topic).split('/')[3]
  return [
    `gcloud pubsub topics create ${topic} --project=${project}`,
    `gcloud pubsub topics add-iam-policy-binding ${topic} --project=${project} --member=${GMAIL_PUBLISHER} --role=${PUBLISHER_ROLE}`,
    `gcloud pubsub subscriptions create ${sub} --project=${project} --topic=${topic} --ack-deadline=30 --push-endpoint=${s.publicUrl.replace(/\/$/, '')}${GMAIL_HOOK} --push-auth-service-account=${s.serviceAccount} --push-auth-token-audience=${s.audience}`,
  ]
}

/** Google refused for want of a permission. */
export class SetupRefused extends Error {}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

/**
 * Makes (or checks) the topic, the publisher's role and the push subscription. Returns what each step found. With
 * `dryRun` nothing is asked of Google. Throws SetupRefused when the service account lacks a permission.
 */
export async function setupPush(s: PushSetup, o: { dryRun?: boolean; fetch?: Fetch; token?: string; log?: (line: string) => void } = {}): Promise<string[]> {
  const log = o.log ?? console.log
  const steps = plan(s)
  if (o.dryRun) {
    for (const st of steps) log(`would ${st.method} ${st.url}  (${st.what})`)
    return steps.map((st) => `planned: ${st.what}`)
  }
  const token = o.token ?? (await accessToken())
  const call: Fetch = o.fetch ?? ((url, init) => fetchWith('google', url, init))
  const ask = async (method: string, url: string, body?: unknown) => {
    const r = await call(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    const text = await r.text()
    const d = text ? (JSON.parse(text) as Record<string, any>) : {}
    if (r.status === 403) throw new SetupRefused(`${method} ${url}: ${d.error?.message ?? 'permission denied'}`)
    return { status: r.status, d }
  }
  const out: string[] = []
  const [topic, policy, sub, modify] = steps as [Step, Step, Step, Step]
  // 1. The topic: made, or there already (409).
  const t = await ask(topic.method, topic.url, topic.body)
  if (t.status !== 200 && t.status !== 409) throw new Error(`topic not made: ${t.status} ${JSON.stringify(t.d).slice(0, 200)}`)
  out.push(t.status === 409 ? 'topic: already there' : 'topic: made')
  // 2. The publisher's role, added to the policy only if missing (setIamPolicy replaces the whole policy).
  const got = await ask('GET', policy.url.replace(':setIamPolicy', ':getIamPolicy'))
  if (got.status !== 200) throw new Error(`topic policy not read: ${got.status}`)
  const bindings = (got.d.bindings ?? []) as Array<{ role: string; members: string[] }>
  const has = bindings.some((b) => b.role === PUBLISHER_ROLE && b.members.includes(GMAIL_PUBLISHER))
  if (has) out.push('publisher: already allowed')
  else {
    const role = bindings.find((b) => b.role === PUBLISHER_ROLE)
    const next = role ? bindings.map((b) => (b === role ? { ...b, members: [...b.members, GMAIL_PUBLISHER] } : b)) : [...bindings, { role: PUBLISHER_ROLE, members: [GMAIL_PUBLISHER] }]
    const set = await ask('POST', policy.url, { policy: { ...got.d, bindings: next } })
    if (set.status !== 200) throw new Error(`publisher not allowed: ${set.status} ${JSON.stringify(set.d).slice(0, 200)}`)
    out.push('publisher: allowed')
  }
  // 3. The subscription, then its push settings, so a changed address or audience is taken up on a second run.
  const made = await ask(sub.method, sub.url, sub.body)
  if (made.status !== 200 && made.status !== 409) throw new Error(`subscription not made: ${made.status} ${JSON.stringify(made.d).slice(0, 200)}`)
  out.push(made.status === 409 ? 'subscription: already there' : 'subscription: made')
  if (made.status === 409) {
    const m = await ask(modify.method, modify.url, modify.body)
    if (m.status !== 200) throw new Error(`push settings not updated: ${m.status} ${JSON.stringify(m.d).slice(0, 200)}`)
    out.push('subscription: push settings up to date')
  }
  return out
}

/** The settings, from the environment, or what is missing. The project is the service account's when not named. */
export function setupFromEnv(env: Record<string, string | undefined> = process.env): PushSetup | string[] {
  const missing = ['GOOGLE_PUSH_TOPIC', 'GOOGLE_PUSH_AUDIENCE', 'GOOGLE_PUSH_SERVICE_ACCOUNT', 'PUBLIC_URL'].filter((k) => !env[k] || env[k] === 'REPLACE_ME')
  if (missing.length) return missing
  let topic = env.GOOGLE_PUSH_TOPIC!
  if (!topic.startsWith('projects/')) topic = `projects/${serviceAccount().project_id}/topics/${topic}`
  return { topic, publicUrl: env.PUBLIC_URL!, audience: env.GOOGLE_PUSH_AUDIENCE!, serviceAccount: env.GOOGLE_PUSH_SERVICE_ACCOUNT! }
}
