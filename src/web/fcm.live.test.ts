// A live check of what the stand-ins cannot show: that Firebase really takes a notification made as web/fcm.ts
// makes it, with the key in this environment. It needs a phone's token from the app's own build
// (IMPULSE_LIVE_FCM_TOKEN) and sends one notification to that phone. Run with npm run test:live.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const token = process.env.IMPULSE_LIVE_FCM_TOKEN
const skip = process.env.IMPULSE_LIVE !== '1' ? 'set IMPULSE_LIVE=1' : !token ? 'set IMPULSE_LIVE_FCM_TOKEN to a phone’s token' : false

test('Firebase takes a notification for a real phone', { skip }, async () => {
  const { fcmOn, sendToPhone } = await import('./fcm.ts')
  assert.equal(fcmOn(), true, 'FCM_SERVICE_ACCOUNT_KEY (or FCM_PROJECT_ID with GCP_SERVICE_ACCOUNT_KEY) is set')
  assert.equal(await sendToPhone(token!, { title: 'Impulse', body: 'A test notification from Impulse’s server.', tag: 'live-check', url: '/chat' }), 'sent')
})
