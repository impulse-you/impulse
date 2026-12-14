// The probe's routing set against a real model: the one `npm run model` serves on this computer. Runs only with
// IMPULSE_LIVE=1 (never in npm test, which must not call a real model): IMPULSE_LIVE=1 npx jest __tests__/live
// Prints each miss and the share right, and fails under the bar.
import { route } from '@/local/engine/turn'
import { computerModel } from '@/local/model/computer'
import { REQUESTS } from '@/local/probe/requests'
import { httpFetch } from '../helpers/httpfetch'

const live = process.env.IMPULSE_LIVE === '1'
const url = process.env.IMPULSE_MODEL_URL ?? 'http://localhost:8080'
/** The share routed right that the computer's model must reach (the phone's bar is Vivek's to set). */
const BAR = 0.9

;(live ? test : test.skip)('the model routes the labelled requests', async () => {
  const model = computerModel(url, httpFetch)
  const misses: string[] = []
  const started = Date.now()
  for (const [text, want] of REQUESTS) {
    const got = await route(model, text, '')
    if (got.kind !== want) misses.push(`${want} -> ${got.kind}: ${text}`)
  }
  const right = (REQUESTS.length - misses.length) / REQUESTS.length
  console.log(`routed ${REQUESTS.length - misses.length} of ${REQUESTS.length} right (${Math.round(right * 100)}%), ${Math.round((Date.now() - started) / REQUESTS.length)} ms each\n${misses.join('\n')}`)
  expect(right).toBeGreaterThanOrEqual(BAR)
}, 600_000)
