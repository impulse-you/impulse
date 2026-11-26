// Live check of computer use: a seat map drawn on a canvas (no buttons for
// structured clicks). The agent must look and click seat 12F.
// Usage: node --env-file=.env scripts/computer-check.ts   (about $0.10)
import { chromium } from 'playwright-core'
import { runAgent } from '../src/agent/claude.ts'
import { computerFor } from '../src/agent/screen.ts'
import type { BrowserSession } from '../src/agent/browser.ts'

const b = await chromium.launch({ executablePath: '/usr/bin/chromium' })
const page = await b.newPage({ viewport: { width: 1024, height: 700 } })
await page.setContent(`<h2 style="font-family:sans-serif">Choose your seat</h2><canvas id="c" width="900" height="520"></canvas><p id="sel" style="font-family:sans-serif">No seat selected</p>
<script>
const c = document.getElementById('c'), g = c.getContext('2d'), seats = []
const cols = ['A','B','C','D','E','F']
for (let r = 10; r <= 15; r++) cols.forEach((col, i) => seats.push({ id: r + col, x: 80 + i * 120 + (i > 2 ? 60 : 0), y: 40 + (r - 10) * 80 }))
g.font = '16px sans-serif'
for (const s of seats) { g.fillStyle = '#cfe8cf'; g.beginPath(); g.arc(s.x, s.y, 26, 0, 7); g.fill(); g.fillStyle = '#111'; g.fillText(s.id, s.x - 14, s.y + 6) }
c.addEventListener('click', (e) => { const r = c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top
  const s = seats.find((s) => (s.x - x) ** 2 + (s.y - y) ** 2 < 26 ** 2); if (s) { document.getElementById('sel').textContent = 'Selected seat ' + s.id; document.title = s.id } })
</script>`)
const session: BrowserSession = { page: async () => page, secrets: new Set(), secretFields: [], screenshots: [], close: async () => {}, open: true }
let done = false
const r = await runAgent({
  purpose: 'computer-check',
  system: 'You operate a web page by looking at screenshots and clicking. Finish with done.',
  input: 'Select seat 12F on the seat map, check that it shows as selected, then call done.',
  tools: [{ name: 'done', description: 'Finish.', input_schema: { type: 'object', properties: {}, additionalProperties: false }, async run() { done = true; return 'ok' } }],
  computer: computerFor(session),
  maxTurns: 12,
  effort: 'low',
  shouldStop: () => done,
})
console.log(`selected: ${await page.title()}  (turns ${r.turns}, $${r.usd.toFixed(3)})`)
await b.close()
process.exit((await Promise.resolve(true)) && done ? 0 : 1)
