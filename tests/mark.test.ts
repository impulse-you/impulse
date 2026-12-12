// Impulse's mark is drawn once, in shared/mark.ts: "im" in one stroke of handwriting with a dot (issue #363). The
// web client and the app draw it from there, and scripts/brand-mark.ts writes the picture files from it. This holds
// the files to the drawing, and the drawing to the room an icon gives it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { MARK_BOX, MARK_CURVES, MARK_DOT, MARK_RING, MARK_START, markLength, markPath, markPoints, markSvg, markWeight } from '../shared/mark.ts'
import { DARK, LIGHT } from '../shared/tokens.ts'
import { MARK_FILES } from '../scripts/brand-mark.ts'

const root = new URL('..', import.meta.url).pathname

test('the mark is one stroke from the foot of the i through the two arches of the m, and a dot', () => {
  assert.equal(MARK_CURVES.length, 6)
  assert.match(markPath(), /^M8\.2 40\.3( C[\d. ]+){6}$/)
  const pts = markPoints()
  // It runs left to right and ends on the right.
  assert.ok(pts[0]![0] < 10 && pts.at(-1)![0] > 54)
  // The dot sits above the first rise of the stroke, as an i's does.
  assert.ok(MARK_DOT.cy < Math.min(...pts.map((p) => p[1])) && Math.abs(MARK_DOT.cx - 19) < 2)
  assert.deepEqual(MARK_START, [8.2, 40.3])
  const n = markLength()
  assert.ok(n > 95 && n < 115, `the stroke is ${n.toFixed(1)} long`)
})

test('it sits in the middle of its square, inside the circle a launcher may crop an icon to', () => {
  const pts = [...markPoints(), [MARK_DOT.cx, MARK_DOT.cy - MARK_DOT.r] as [number, number]]
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1])
  const mid = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]
  assert.ok(Math.abs(mid[0]! - MARK_BOX / 2) < 1.5 && Math.abs(mid[1]! - MARK_BOX / 2) < 1.5, `its middle is ${mid.map((v) => v.toFixed(1))}`)
  // Drawn at 0.6 of an icon, every point is within 0.4 of the icon's width from its centre (Android's safe circle).
  for (const [x, y] of pts) assert.ok(Math.hypot(x - 32, y - 32) * 0.6 <= 0.4 * MARK_BOX, `${x},${y}`)
})

test('the line is heavier the smaller the mark is drawn', () => {
  assert.deepEqual([16, 24, 32, 52, 84].map(markWeight), [5.6, 4.4, 3.4, 2.8, 2.4])
})

test('a picture of the mark carries the stroke, the dot, its ground and nothing else', () => {
  const plain = markSvg({ size: 64, scale: 1, ink: '#000000' })
  assert.ok(plain.includes(`d="${markPath()}"`) && plain.includes('stroke="#000000"') && !plain.includes('<rect') && plain.split('<circle').length === 2)
  const disc = markSvg({ size: 128, scale: 0.7, ink: LIGHT.ink, ground: { shape: 'disc', fill: LIGHT.surface, line: LIGHT.line } })
  // The ring's whole width is inside the picture: its outer edge stops short of the picture's edge.
  assert.match(disc, /<circle cx="64" cy="64" r="62" fill="#ffffff" stroke="#e8e5df" stroke-width="2"\/>/)
  assert.match(disc, /scale\(1\.4\)/)
  assert.ok(markSvg({ size: 32, scale: 0.8, ink: LIGHT.ink, ground: { shape: 'rounded', fill: LIGHT.paper } }).includes('rx="7"'))
})

test('the picture files are exactly what the drawing and the palette make', () => {
  assert.ok(Object.keys(MARK_FILES).length >= 3)
  for (const [path, make] of Object.entries(MARK_FILES)) {
    assert.ok(existsSync(root + path), `${path} is written (node scripts/brand-mark.ts)`)
    assert.equal(readFileSync(root + path, 'utf8'), make(), `${path} is out of date: run node scripts/brand-mark.ts`)
  }
  // Light and dark each use their own theme's colours.
  assert.ok(MARK_FILES['web/public/brand/impulse-mark-light.svg']!().includes(LIGHT.ink))
  assert.ok(MARK_FILES['web/public/brand/impulse-mark-dark.svg']!().includes(DARK.ink))
})

test('the printed "im" is gone: no old avatar or icon file is left or named', () => {
  const brand = readdirSync(root + 'web/public/brand')
  for (const gone of ['impulse-avatar-light.svg', 'impulse-avatar-dark.svg', 'impulse-icon-light.svg', 'impulse-icon-dark.svg']) assert.ok(!brand.includes(gone), gone)
  for (const p of ['web/index.html', 'src/pages/pages.ts', 'web/src/components/chat/wa-icons.tsx', 'mobile/scripts/brand.sh']) {
    assert.ok(!/impulse-(avatar|icon)-(light|dark)/.test(readFileSync(root + p, 'utf8')), p)
  }
})

test("the ring round the mark is whole: no part of it is cut by its picture's edge", () => {
  // The owner's screenshot, 2026-12-12: the ring was drawn with its outer edge exactly on the edge of its square, so
  // the square cut it flat at the top, the bottom and each side.
  assert.ok(MARK_RING.r + MARK_RING.width / 2 <= MARK_BOX / 2 - 0.4, `the ring reaches ${MARK_RING.r + MARK_RING.width / 2} of ${MARK_BOX / 2}`)
  // The app draws it from that one measure (the web's is the picture's own round edge, below).
  for (const p of ['mobile/src/ui/Mark.tsx']) {
    const src = readFileSync(root + p, 'utf8')
    assert.ok(src.includes('MARK_RING.width'), p)
    assert.ok(!/MARK_BOX \/ 2 - 0\.6/.test(src), `${p} no longer draws its ring half over the edge of its square`)
  }
  // The app's picture stands alone, so its ring is wholly inside. On the web the disc and its ring are the round
  // picture's own background and an inset hairline, which the browser draws smoothly at any size and zoom: a ring
  // drawn in the picture on the edge of its circular cut came out uneven when zoomed (the owner, 2026-12-13).
  assert.ok(readFileSync(root + 'mobile/src/ui/Mark.tsx', 'utf8').includes('r={MARK_RING.r}'))
  const icon = readFileSync(root + 'web/src/components/chat/wa-icons.tsx', 'utf8')
  assert.ok(!icon.includes('impulse-mark-ring') && !icon.includes('impulse-mark-disc'), 'no ring or disc drawn inside the web picture')
  const css = readFileSync(root + 'web/src/styles.css', 'utf8')
  assert.match(css, /\.impulse-mark \{[^}]*background: var\(--m-disc\);[^}]*box-shadow: inset 0 0 0 1px var\(--m-line\);/)
  // And the picture files: in each disc the ring's outer edge is inside the picture.
  for (const [path, make] of Object.entries(MARK_FILES)) {
    const m = /viewBox="0 0 (\d+) \d+".*?<circle cx="[\d.]+" cy="[\d.]+" r="([\d.]+)" fill="[^"]+" stroke="[^"]+" stroke-width="([\d.]+)"/.exec(make())
    if (m) assert.ok(Number(m[2]) + Number(m[3]) / 2 < Number(m[1]) / 2, path)
  }
})

test("nothing behind Impulse's mark on the web has a colour of its own, which would show round its edge", () => {
  // The owner's screenshots, 2026-12-13: the chat list's round frame was ink, the light colour in the dark theme, and
  // showed round the mark's edge as a second, rough ring. A frame that holds the mark is coloured only for a group.
  // Every file of the web client that draws the mark, so a frame added later (the call's screen was missed once) is
  // held to it too.
  const all: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = d + f
      if (statSync(p).isDirectory()) walk(p + '/')
      else if (p.endsWith('.tsx')) all.push(p)
    }
  }
  walk(root + 'web/src/')
  const drawing = all.filter((p) => readFileSync(p, 'utf8').includes('<ImpulseAvatar'))
  assert.ok(drawing.some((p) => p.endsWith('call-sheet.tsx')), 'the call screen is among them')
  for (const p of drawing) {
    const src = readFileSync(p, 'utf8')
    // The frame is the element just before the mark: what opens within a few lines of it.
    for (let at = src.indexOf('<ImpulseAvatar'); at >= 0; at = src.indexOf('<ImpulseAvatar', at + 1)) {
      assert.doesNotMatch(src.slice(Math.max(0, at - 300), at), /rounded-full bg-ink/, `${p} frames the mark in ink`)
    }
  }
})

test('nothing coloured lies under a picture in the web client, which would show round its edge', () => {
  // At a round corner the browser smooths the edge of each thing drawn there, so a colour under a picture shows
  // through as a thin line along the curve: the white under a link card's picture did (the owner's screenshot,
  // 2026-12-13). A picture has no background of its own, and a message's picture tile no colour under it.
  const all: string[] = []
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = d + f
      if (statSync(p).isDirectory()) walk(p + '/')
      else if (p.endsWith('.tsx')) all.push(p)
    }
  }
  walk(root + 'web/src/components/chat/')
  for (const p of all) {
    const src = readFileSync(p, 'utf8')
    for (const m of src.matchAll(/<img\b[^>]*className="([^"]*)"/g)) assert.doesNotMatch(m[1]!, /(^|\s)bg-(?!cover|center)/, `${p}: a picture with a background, ${m[1]}`)
  }
  const bubble = readFileSync(root + 'web/src/components/chat/bubble.tsx', 'utf8')
  assert.doesNotMatch(bubble, /overflow-hidden bg-\[var\(--chat-press-strong\)\] bg-cover/, "a message's picture tile has no colour under the picture")
})
