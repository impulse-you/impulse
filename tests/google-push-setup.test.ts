// The one-time Google Cloud setup for Gmail push (scripts/google-push-setup.ts): a dry run that asks Google nothing,
// a run that makes the topic, Gmail's right to publish and the push subscription, a second run that changes nothing
// but the push settings, and the gcloud commands printed when the service account may not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { gcloudCommands, GMAIL_PUBLISHER, plan, setupFromEnv, setupPush, SetupRefused, subscriptionOf, type PushSetup } from '../src/connect/pushsetup.ts'

const S: PushSetup = { topic: 'projects/impulse-test/topics/gmail', publicUrl: 'https://app.example/', audience: 'https://app.example/api/webhooks/google/gmail', serviceAccount: 'push@impulse-test.iam.gserviceaccount.com' }

/** Pub/Sub as a stand-in: what exists, and every request made. */
function pubsub(o: { refuse?: boolean } = {}) {
  const made = new Set<string>()
  let policy: { bindings?: Array<{ role: string; members: string[] }>; etag: string } = { etag: 'e1', bindings: [{ role: 'roles/pubsub.viewer', members: ['user:owner@example.com'] }] }
  const asked: Array<{ method: string; url: string; body: any }> = []
  const fetch = async (url: string, init: RequestInit) => {
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    asked.push({ method: String(init.method), url, body })
    const reply = (status: number, d: unknown = {}) => new Response(JSON.stringify(d), { status })
    if (o.refuse) return reply(403, { error: { message: 'User not authorized to perform this action.' } })
    if (url.endsWith(':getIamPolicy')) return reply(200, policy)
    if (url.endsWith(':setIamPolicy')) { policy = { ...body.policy, etag: 'e2' }; return reply(200, policy) }
    if (url.endsWith(':modifyPushConfig')) return reply(200, {})
    if (init.method === 'PUT') {
      if (made.has(url)) return reply(409, { error: { status: 'ALREADY_EXISTS' } })
      made.add(url)
      return reply(200, { name: url })
    }
    return reply(404)
  }
  return { fetch, asked, policy: () => policy }
}

test('a dry run says what it would do and asks Google nothing', async () => {
  const p = pubsub()
  const lines: string[] = []
  const out = await setupPush(S, { dryRun: true, fetch: p.fetch, log: (l) => lines.push(l) })
  assert.equal(p.asked.length, 0)
  assert.equal(out.length, 4)
  assert.match(lines.join('\n'), /PUT https:\/\/pubsub\.googleapis\.com\/v1\/projects\/impulse-test\/topics\/gmail/)
  const sub = plan(S)[2]!.body as any
  assert.equal(sub.pushConfig.pushEndpoint, 'https://app.example/api/webhooks/google/gmail')
  assert.deepEqual(sub.pushConfig.oidcToken, { serviceAccountEmail: S.serviceAccount, audience: S.audience })
  assert.equal(subscriptionOf(S.topic), 'projects/impulse-test/subscriptions/gmail-push')
})

test('the setup makes the topic, lets Gmail publish, and makes the push subscription; again it changes nothing else', async () => {
  const p = pubsub()
  assert.deepEqual(await setupPush(S, { fetch: p.fetch, token: 't' }), ['topic: made', 'publisher: allowed', 'subscription: made'])
  const bindings = p.policy().bindings!
  assert.ok(bindings.some((b) => b.role === 'roles/pubsub.publisher' && b.members.includes(GMAIL_PUBLISHER)))
  assert.ok(bindings.some((b) => b.role === 'roles/pubsub.viewer'), 'the policy is added to, never replaced')
  assert.ok(p.asked.every((a) => a.url.startsWith('https://pubsub.googleapis.com/v1/')))
  assert.deepEqual(await setupPush(S, { fetch: p.fetch, token: 't' }), ['topic: already there', 'publisher: already allowed', 'subscription: already there', 'subscription: push settings up to date'])
  assert.equal(p.asked.filter((a) => a.url.endsWith(':setIamPolicy')).length, 1)
})

test('without the permission it stops, and the gcloud commands do the same', async () => {
  await assert.rejects(setupPush(S, { fetch: pubsub({ refuse: true }).fetch, token: 't' }), SetupRefused)
  const c = gcloudCommands(S)
  assert.equal(c[0], 'gcloud pubsub topics create gmail --project=impulse-test')
  assert.equal(c[1], `gcloud pubsub topics add-iam-policy-binding gmail --project=impulse-test --member=${GMAIL_PUBLISHER} --role=roles/pubsub.publisher`)
  assert.match(c[2]!, /^gcloud pubsub subscriptions create gmail-push --project=impulse-test --topic=gmail --ack-deadline=60 --push-endpoint=https:\/\/app\.example\/api\/webhooks\/google\/gmail --push-auth-service-account=push@impulse-test\.iam\.gserviceaccount\.com --push-auth-token-audience=https:\/\/app\.example\/api\/webhooks\/google\/gmail$/)
})

test('the settings come from the environment, and the script says which are missing', () => {
  assert.deepEqual(setupFromEnv({ GOOGLE_PUSH_TOPIC: 'projects/p/topics/t' }), ['GOOGLE_PUSH_AUDIENCE', 'GOOGLE_PUSH_SERVICE_ACCOUNT', 'PUBLIC_URL'])
  assert.deepEqual(setupFromEnv({ GOOGLE_PUSH_TOPIC: 'projects/p/topics/t', GOOGLE_PUSH_AUDIENCE: 'a', GOOGLE_PUSH_SERVICE_ACCOUNT: 's', PUBLIC_URL: 'https://x' }), { topic: 'projects/p/topics/t', audience: 'a', serviceAccount: 's', publicUrl: 'https://x' })
  const env = { ...process.env, GOOGLE_PUSH_TOPIC: S.topic, GOOGLE_PUSH_AUDIENCE: S.audience, GOOGLE_PUSH_SERVICE_ACCOUNT: S.serviceAccount, PUBLIC_URL: 'https://app.example' }
  const out = execFileSync(process.execPath, ['scripts/google-push-setup.ts', '--dry-run'], { env, encoding: 'utf8' })
  assert.match(out, /would PUT https:\/\/pubsub\.googleapis\.com\/v1\/projects\/impulse-test\/subscriptions\/gmail-push/)
})
