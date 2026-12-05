// The cloud computer: the person's signed-in browser and their computer sandbox at E2B. No test here starts a
// sandbox or calls E2B: each one stands in for the service.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { browserTools, type BrowserSession } from '../src/agent/browser.ts'

/** A browser session whose page records where it was sent, and stops there. */
function recordingSession() {
  const went: string[] = []
  let pages = 0
  const page = { goto: async (url: string) => { went.push(url); throw new Error('stopped here') } }
  const session: BrowserSession = { page: async () => (pages++, page as never), secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
  const open = Object.fromEntries(browserTools(session, { userId: 'u' }).map((t) => [t.name, t])).browser_open!
  return { open, went, pages: () => pages }
}

test('the browser opens web links only: never a file on the sandbox, nor any other scheme', async () => {
  const s = recordingSession()
  // The cookie file the profile export writes, and other ways into the machine or the browser itself.
  for (const url of ['file:///home/user/.config/impulse/chrome/impulse-cookies.json', 'FILE:///etc/passwd', 'view-source:file:///etc/passwd', 'chrome://settings/passwords', 'javascript:alert(1)', 'data:text/html,<script>1</script>', 'about:blank', 'not a link', '']) {
    await assert.rejects(s.open.run({ url }), /http or https/, url)
  }
  assert.deepEqual(s.went, [], 'nothing was opened')
  assert.equal(s.pages(), 0, 'and no browser was taken for it')
  for (const url of ['https://shop.example/a?b=1', 'http://shop.example/']) await assert.rejects(s.open.run({ url }), /stopped here/)
  assert.deepEqual(s.went, ['https://shop.example/a?b=1', 'http://shop.example/'])
})
