// Keeps every test that imports it off the real messaging providers and E2B. The .env holds real keys, so a test
// that reached one would use them: a number lookup, a balance check, a message to a real person. A request to one
// of these hosts is refused with an error naming the host. Some callers swallow errors (the number lookups, the
// capacity checks), so the test file is also failed when it ends, with the hosts it tried. Every other request
// goes through: this machine, and the R2 development bucket some tests use on purpose.
// Only in a test run: scripts in scripts/ and tests/scenarios load testdb.ts too, and some reach a provider on
// purpose (scripts/live-task.ts drives a real E2B browser). Imports nothing, so testdb.ts can load it first.
const PROVIDERS = ['graph.facebook.com', 'lookaside.fbsbx.com', 'api.telegram.org', 'api.linqapp.com', 'api.twilio.com', 'api.resend.com', 'e2b.app', 'e2b.dev', 'fcm.googleapis.com']

/** The provider hosts this test file tried to reach. */
export const refused: string[] = []

const testRun = !!process.env.NODE_TEST_CONTEXT || /\.test\.[cm]?[jt]s$/.test(process.argv[1] ?? '')
const real = globalThis.fetch
if (testRun) globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  let host = ''
  try {
    host = new URL(input instanceof Request ? input.url : String(input)).hostname
  } catch {}
  if (PROVIDERS.some((p) => host === p || host.endsWith(`.${p}`))) {
    refused.push(host)
    // The host only, never the address: Telegram's carries the bot's token.
    const err = new Error(`a test tried to reach ${host}, a real provider: give the code a stand-in`)
    console.error(`[no-providers] ${err.message}\n${(new Error().stack ?? '').split('\n').slice(2, 8).join('\n')}`)
    throw err
  }
  return real(input, init)
}) as typeof fetch

process.on('exit', () => {
  if (!refused.length) return
  console.error(`[no-providers] this test file tried to reach real providers: ${[...new Set(refused)].join(', ')}`)
  process.exitCode = 1
})
