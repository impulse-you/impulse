// A starred message or a search result older than what the chat has loaded (review of PR #243): the chat looks for
// it a few seconds, then says it is further back, rather than giving up in silence. Gone to from Starred in this chat,
// and on opening the chat from another's search or Starred.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { chromium } = require('playwright-core')
const b = await chromium.launch()
const said = 'That message is further back. Scroll up to load it.'
for (const how of ['from Starred in this chat', 'on opening the chat']) {
  const ctx = await b.newContext({ viewport: { width: 1420, height: 910 } })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  await ctx.addInitScript((open) => {
    try {
      localStorage.setItem('impulse:push-asked', '1')
      if (open && !sessionStorage.getItem('check-opened')) (sessionStorage.setItem('check-opened', '1'), sessionStorage.setItem('impulse:find', JSON.stringify({ thread: 'impulse', id: 'not-loaded' })))
    } catch {}
  }, how === 'on opening the chat')
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/chat', { waitUntil: 'load' }); await p.waitForTimeout(1500)
  if (how === 'from Starred in this chat') await p.evaluate(() => window.dispatchEvent(new CustomEvent('impulse:find', { detail: { thread: 'impulse', id: 'not-loaded' } })))
  const t0 = Date.now()
  const shown = await p.getByText(said).waitFor({ timeout: 6000 }).then(() => true, () => false)
  console.log(`${how}: it says the message is further back:`, shown, `(${Math.round((Date.now() - t0) / 100) / 10}s)`)
  await ctx.close()
}
await b.close()
