// Safari on an iPhone colours its top and bottom bars from the bars fixed at the page's edges, and reads them again
// only when one appears (lib/theme.ts showEdgeBarsAgain). When the phone switches theme, the header and the tab bar
// are taken away for a frame and put back, both ways, light to dark and dark to light (owner, 2026-12-08). Android
// leaves them alone. The theme is switched with General's choice, which runs the same code as the phone's switch.
import { createRequire } from 'node:module'
const CHAT_BASE = process.env.CHAT_BASE ?? 'http://localhost:3110'
const CHAT_SESSION = process.env.CHAT_SESSION ?? ''
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
for (const [name, eng, dev, nudged] of [['iPhone', webkit, devices['iPhone 15'], true], ['Android', chromium, devices['Pixel 7'], false]]) {
  const b = await eng.launch()
  const ctx = await b.newContext({ ...dev, colorScheme: 'light' })
  await ctx.addCookies([{ name: 'imp_s', value: CHAT_SESSION, url: CHAT_BASE, httpOnly: true, sameSite: 'Lax' }])
  const p = await ctx.newPage()
  await p.goto(CHAT_BASE + '/settings/general', { waitUntil: 'load' })
  await p.locator('[data-edge-bar]').first().waitFor({ timeout: 8000 })
  for (const scheme of ['dark', 'light']) {
    await p.evaluate(() => {
      window.__hidden = 0
      const bars = [...document.querySelectorAll('[data-edge-bar]')]
      window.__obs?.disconnect()
      window.__obs = new MutationObserver(() => bars.forEach((x) => x.style.display === 'none' && window.__hidden++))
      bars.forEach((x) => window.__obs.observe(x, { attributes: true, attributeFilter: ['style'] }))
    })
    // The same change as the phone's switch (lib/theme.ts apply): Playwright's WebKit does not pass a simulated switch
    // of the phone's theme to the page, so the choice in General is made instead.
    await p.getByRole('radio', { name: scheme === 'dark' ? 'Dark' : 'Light' }).click()
    await p.waitForTimeout(400)
    const r = await p.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      bars: document.querySelectorAll('[data-edge-bar]').length,
      hidden: window.__hidden,
      shownNow: [...document.querySelectorAll('[data-edge-bar]')].every((x) => x.style.display !== 'none'),
    }))
    const ok = r.theme === scheme && r.bars === 2 && r.shownNow && (nudged ? r.hidden >= 2 : r.hidden === 0)
    console.log(`${name}: switched to ${scheme}, the edge bars are ${nudged ? 'taken away for a frame and back' : 'left alone'}:`, ok, JSON.stringify(r))
  }
  await b.close()
}
