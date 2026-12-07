// The app's manifest: as written for every browser, except Samsung Internet, which is sent dark colours and dark
// icons. Samsung draws its installed app's start-up screen and navigation bar from it, and darkens a light page on
// its own, so its installed app is always dark (lib/theme.ts) and its frame must match (owner, 2026-12-07).
import { fakeDist, startServer, stopServer, base } from './helpers/acct-standins.ts'
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'

const SAMSUNG = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/130.0 Mobile Safari/537.36'
const CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'

before(async () => {
  const dist = fakeDist()
  copyFileSync(join(import.meta.dirname, '..', 'web', 'public', 'manifest.webmanifest'), join(dist, 'manifest.webmanifest'))
  await startServer()
})
after(async () => {
  await stopServer()
})

const get = async (agent: string) => {
  const r = await fetch(`${base}/manifest.webmanifest`, { headers: { 'user-agent': agent } })
  return { r, m: (await r.json()) as { background_color: string; theme_color: string; icons: Array<{ src: string }> } }
}

test('Samsung Internet gets a dark manifest with dark icons, and every other browser the one as written', async () => {
  const samsung = await get(SAMSUNG)
  assert.equal(samsung.r.status, 200)
  assert.equal(samsung.r.headers.get('content-type'), 'application/manifest+json')
  assert.match(samsung.r.headers.get('vary') ?? '', /User-Agent/i, 'caches keep the two apart')
  assert.match(samsung.r.headers.get('cache-control') ?? '', /^private/, 'never kept by a cache between, which could hand it to everyone')
  assert.deepEqual([samsung.m.background_color, samsung.m.theme_color], ['#111214', '#111214'])
  assert.ok(samsung.m.icons.every((i) => i.src.endsWith('-dark.png')))
  const chrome = await get(CHROME)
  assert.deepEqual([chrome.m.background_color, chrome.m.theme_color], ['#fbfbfa', '#fbfbfa'])
  assert.ok(chrome.m.icons.every((i) => !i.src.includes('-dark')))
})
