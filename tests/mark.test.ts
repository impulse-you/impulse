// Impulse's mark is drawn once, in shared/mark.ts: "im" in one stroke of handwriting with a dot (issue #363). The
// web client and the app draw it from there, and scripts/brand-mark.ts writes the picture files from it. This holds
// the files to the drawing, and the drawing to the room an icon gives it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { MARK_BOX, MARK_CURVES, MARK_DOT, MARK_FLOW_MS, MARK_FLOW_PART, MARK_START, markFlowLength, markFlowPath, markFlowPoints, markLength, markPath, markPoints, markSvg, markWeight } from '../shared/mark.ts'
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

test('while Impulse works, ink flows in at one border, through the whole mark, and out at the other', () => {
  // The owner, 2026-12-12, on the first two tries: the stroke drawn, wiped and drawn again read as starting over.
  // Then ink that moved only inside the letters did not reach the button's edges, a faint "im" sat behind it, and
  // when the work ended the mark was left half drawn.
  const pts = markFlowPoints()
  // The line the ink follows is the mark's own stroke with a lead in from the left and a lead out to the right, far
  // enough to pass the round edge of an avatar (the mark is drawn at 0.84 of its disc, so the edge is 6.1 outside).
  assert.ok(pts[0]![0] <= -8 && pts.at(-1)![0] >= MARK_BOX + 8, `it runs from ${pts[0]![0]} to ${pts.at(-1)![0]}`)
  assert.ok(markFlowPath().includes(markPath().replace(/^M[\d. -]+/, '')), "the mark's own stroke is in the middle of it, unchanged")
  assert.ok(markFlowLength() > markLength() + 20)
  // Left to right the whole way: it never doubles back at the joins.
  assert.ok(Math.abs(pts[0]![1] - pts.at(-1)![1]) < 3, 'it comes in and leaves at about the same height')
  assert.ok(MARK_FLOW_PART > 0.5 && MARK_FLOW_PART < 0.85)
  assert.ok(MARK_FLOW_MS >= 1400 && MARK_FLOW_MS <= 2800)
  const css = readFileSync(root + 'web/src/styles.css', 'utf8')
  const ink = Math.round(MARK_FLOW_PART * 100)
  // The ink and the gap behind it are the whole line together, so when the pattern has moved by one line it is where
  // it began: ink comes in on the left as it leaves on the right, and nothing is seen to start over.
  assert.ok(css.includes(`stroke-dasharray: ${ink} ${100 - ink};`))
  assert.ok(css.includes(`animation: impulse-flow ${MARK_FLOW_MS}ms linear infinite;`))
  assert.match(css, /@keyframes impulse-flow \{ from \{ stroke-dashoffset: 100; \} to \{ stroke-dashoffset: 0; \} \}/)
  // Nothing is drawn behind the ink.
  assert.ok(!css.includes('impulse-mark-under') && !css.includes('impulse-write'))
  const web = readFileSync(root + 'web/src/components/chat/wa-icons.tsx', 'utf8')
  assert.ok(!web.includes('impulse-mark-under') && web.includes('markFlowPath'))
  // In the app the moving line and the still mark are two different shapes, so when the work ends the whole mark is
  // drawn afresh and can never be left half drawn.
  const app = readFileSync(root + 'mobile/src/ui/Mark.tsx', 'utf8')
  assert.ok(app.includes('MARK_FLOW_PART') && app.includes('MARK_FLOW_MS') && app.includes('Easing.linear') && app.includes('markFlowPath') && !app.includes('MARK_FLOW_UNDER'))
  assert.match(app, /flowing \? \(\s*<Flow /, 'the flowing line is drawn only while it flows')
})
