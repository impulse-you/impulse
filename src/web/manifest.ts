// The app's manifest, sent dark to Samsung Internet. Samsung draws its installed app's start-up screen and
// navigation bar from the manifest's colours and icons, and its forced dark mode darkens a light page on its own, so
// its installed app is always dark (web/src/lib/theme.ts) and its frame is made to match (owner, 2026-12-07). Every
// other browser gets the file as written (web/public/manifest.webmanifest).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dist, route } from '../server.ts'

/** The app's dark paper, as lib/theme.ts paints it. */
const DARK = '#111214'

route('GET', '/manifest.webmanifest', async (req, res) => {
  const text = await readFile(join(dist(), 'manifest.webmanifest'), 'utf8')
  const samsung = /SamsungBrowser\//.test(String(req.headers['user-agent'] ?? ''))
  let out = text
  if (samsung) {
    const m = JSON.parse(text) as { background_color?: string; theme_color?: string; icons?: Array<{ src: string }> }
    m.background_color = DARK
    m.theme_color = DARK
    m.icons = (m.icons ?? []).map((i) => ({ ...i, src: i.src.replace(/\.png$/, '-dark.png') }))
    out = JSON.stringify(m)
  }
  // One address answers two ways: kept only by the phone itself, never by a cache between, which could hand
  // Samsung's dark file to everyone.
  res.writeHead(200, { 'content-type': 'application/manifest+json', 'cache-control': 'private, max-age=3600', vary: 'User-Agent' })
  res.end(out)
})
