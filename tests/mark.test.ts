// Impulse's mark is drawn once, in shared/mark.ts: "im" in one stroke of handwriting with a dot (issue #363). The
// web client and the app draw it from there, and scripts/brand-mark.ts writes the picture files from it. This holds
// the files to the drawing, and the drawing to the room an icon gives it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { MARK_BOX, MARK_CURVES, MARK_DOT, MARK_FLOW_MS, MARK_FLOW_PART, MARK_START, markLength, markPath, markPoints, markSvg, markWeight } from '../shared/mark.ts'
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
  assert.match(disc, /<circle cx="64" cy="64" r="63" fill="#ffffff" stroke="#e8e5df" stroke-width="2"\/>/)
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

test('while Impulse works the ink flows through the mark without a break, at one pace on the web and in the app', () => {
  // The owner, 2026-12-12: the stroke was drawn, wiped and drawn again, which read as starting over each time. Now a
  // stretch of ink travels along a faint whole "im", entering at one end as it leaves the other.
  assert.ok(MARK_FLOW_PART > 0.4 && MARK_FLOW_PART < 0.8, 'a stretch of the stroke, not all of it and not a dot')
  assert.ok(MARK_FLOW_MS >= 1200 && MARK_FLOW_MS <= 2400)
  const css = readFileSync(root + 'web/src/styles.css', 'utf8')
  // On the web the stroke counts as 100 long. The ink and the gap after it add up to the whole stroke, so when the
  // pattern has moved by one stroke it is where it began, and the loop has no seam.
  const ink = Math.round(MARK_FLOW_PART * 100)
  assert.ok(css.includes(`stroke-dasharray: ${ink} ${100 - ink};`), `the web's dash is ${ink} of ink and ${100 - ink} of gap`)
  assert.ok(css.includes(`animation: impulse-flow ${MARK_FLOW_MS}ms linear infinite;`), 'at the shared pace, never easing in or out')
  assert.match(css, /@keyframes impulse-flow \{ from \{ stroke-dashoffset: 100; \} to \{ stroke-dashoffset: 0; \} \}/)
  assert.ok(!css.includes('impulse-write'), 'the motion that started over is gone')
  // The app moves the same pattern by the stroke's own length.
  const app = readFileSync(root + 'mobile/src/ui/Mark.tsx', 'utf8')
  assert.ok(app.includes('MARK_FLOW_PART') && app.includes('MARK_FLOW_MS') && app.includes('Easing.linear') && !app.includes('withSequence'))
})
