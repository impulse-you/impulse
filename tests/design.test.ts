// The design system's scales are kept, not just written down (issue #394, docs/design.md): every corner, text size,
// shadow, spacing and duration off the scales is counted per file, and a count may fall but never rise.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { findStrays, RECORD, scanApp, scanCss, scanWeb, type Counts } from '../scripts/design/strays.ts'

test('no file has more values off the scales than it had: new code takes them from the scales', () => {
  const was = JSON.parse(readFileSync(RECORD, 'utf8')) as Counts
  const now = findStrays()
  const rose: string[] = []
  const fell: string[] = []
  for (const [file, kinds] of Object.entries(now)) {
    for (const [kind, n] of Object.entries(kinds)) {
      const before = was[file]?.[kind as keyof typeof kinds] ?? 0
      if (n! > before) rose.push(`${file}: ${n} ${kind} values off the scale, was ${before}`)
    }
  }
  for (const [file, kinds] of Object.entries(was)) {
    for (const [kind, n] of Object.entries(kinds)) if ((now[file]?.[kind as keyof typeof kinds] ?? 0) < n!) fell.push(`${file} ${kind}`)
  }
  assert.deepEqual(rose, [], 'take the value from the scales in shared/tokens.ts (docs/design.md says which), or add a step to a scale there')
  assert.deepEqual(fell, [], 'fewer values off the scales: well done. Record it with `node scripts/design/strays.ts --write` so they stay gone')
})

test('the count sees what is off the scales and lets through what is on them', () => {
  // On the scales: their own classes, their numbers, and their own variables.
  assert.deepEqual(scanWeb(`"rounded-card rounded-full text-small elevation-floating motion-quick duration-150 p-4 px-[12px] rounded-[var(--radius-card)] rounded-[calc(var(--br)_-_var(--qi))] text-[#fff] text-[var(--chat-ink)]"`), {})
  // Off them: Tailwind's own sizes, other numbers, and a variable that is not a scale's.
  assert.deepEqual(scanWeb(`"rounded-lg rounded-t-xl rounded-[10px] text-sm text-[15px] shadow-md shadow-[0_1px_3px_rgb(0_0_0/0.2)] shadow-[var(--chat-pop)] px-[13px] duration-[160ms] duration-240 rounded-[var(--chat-r)]"`), { radius: 4, text: 2, shadow: 3, space: 1, motion: 2 })
  // Drawn details are counted apart: a tiny corner, a badge's digit, a hairline gap, text-relative lengths, a long
  // choreographed animation. Insets against the screen's edges are not spacing at all.
  assert.deepEqual(scanWeb(`"rounded-[1.5px] text-[9px] text-5xl gap-[1.25px] pl-[1.6em]" style={{ animation: 'bin 900ms ease both' }}`), { drawn: 6 })
  assert.deepEqual(scanWeb(`"pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[calc(var(--status-clear)+4.25rem)] mt-[12vh]"`), {})
  assert.deepEqual(scanWeb(`"animate-[rise-in_160ms_ease-out] animate-[fade-in_150ms_ease-out] animate-[blink_0.5s_infinite]"`), { motion: 1, drawn: 1 })
  assert.deepEqual(scanWeb(`style={{ borderRadius: 14, fontSize: 15, transition: 'opacity 260ms' }}`), { text: 1, motion: 1 })
  assert.deepEqual(scanWeb(`el.animate([{ borderRadius: '10px' }], { duration: 220 })`), { radius: 1, motion: 1 }, 'an animation started in code counts too')
  assert.deepEqual(scanWeb(`// as rounded-lg would\n/* text-sm here */ {/* shadow-md */} 'rounded-card'`), {}, 'a class named in a comment is not counted')
  assert.deepEqual(scanCss(`.a { border-radius: 22px; font-size: 13px; box-shadow: var(--elevation-flat); transition: opacity 0.18s; } /* border-radius: 3px */ .b { --radius-card: 14px; --chat-shadow: 0 1px 2px black; box-shadow: 0 0 0 1px red; } .c { box-shadow: 0 2px 8px black; animation-duration: 0.01ms; font-size: 16px !important; }`), { text: 1, motion: 1, shadow: 2 }, 'a hairline ring is a line, and reduced motion and an important 16 are fine')
  assert.deepEqual(scanApp(`{ borderRadius: 22, fontSize: 30, padding: 16, gap: 10, marginTop: -6, duration: 200 }`), { space: 2 })
  assert.deepEqual(scanApp(`{ borderRadius: 13, fontSize: 25, duration: 260, borderRadius: size / 2 }`), { radius: 1, text: 1, motion: 1 })
})

test("the web's class merge knows the scales' names, so a size is never dropped as if it were a colour", async () => {
  const { cn } = await import('../web/src/lib/utils.ts')
  assert.equal(cn('text-small', 'text-[var(--chat-quote-ink)]'), 'text-small text-[var(--chat-quote-ink)]')
  assert.equal(cn('text-small', 'text-fine'), 'text-fine')
  assert.equal(cn('rounded-surface', 'rounded-card'), 'rounded-card')
  assert.equal(cn('text-body', 'text-ink'), 'text-body text-ink')
})

test('the /design catalog is one of the app\'s own pages: answered on a reload, and signed-out visitors are sent to sign in', async () => {
  // The review of #401: a reload of /design got the server's 404, with no boot data and no redirect to sign in.
  const { isPage, pageRedirect } = await import('../src/web/boot.ts')
  assert.equal(isPage('/design'), true)
  assert.equal(pageRedirect(new URL('http://localhost/design'), undefined), '/signin?next=%2Fdesign')
  const server = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8')
  assert.match(server, /\[\/\^\\\/design\\\/\?\$\/, 'src\/routes\/design\.tsx'\]/, 'and its code is sent with the page')
})

test('a shadow level joins a ring as Tailwind\'s own shadows do, and a later shadow class replaces it', async () => {
  // The review of #401: the levels set box-shadow outright, so a ring beside one was never drawn, and the held Android
  // mic kept its shadow under shadow-none.
  const sheet = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
  for (const k of ['flat', 'floating', 'overlay']) {
    const rule = sheet.match(new RegExp(`@utility elevation-${k} \\{([^}]*)\\}`))?.[1] ?? ''
    assert.match(rule, new RegExp(`--tw-shadow: var\\(--elevation-${k}\\)`), k)
    assert.match(rule, /var\(--tw-ring-shadow/, `${k} keeps a ring`)
  }
  const { cn } = await import('../web/src/lib/utils.ts')
  assert.equal(cn('elevation-flat', 'shadow-none'), 'shadow-none')
  assert.equal(cn('elevation-floating', 'ring-1'), 'elevation-floating ring-1')
})

test("Tailwind's own corner and shadow names make nothing now, so each one counts, a bare one too", () => {
  assert.deepEqual(scanWeb(`"shadow rounded rounded-t rounded-sm"`), { shadow: 1, radius: 3 })
})

test('a focus ring takes its colour only while it shows, never the field\'s resting edge', () => {
  // The review of #401: `focus-within:ring-3 ring-[var(--chat-ring)]` coloured the composer's resting hairline with the
  // focus colour, as the merge kept only the last ring colour.
  const walk = (d: URL): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, d)) : e.name.endsWith('.tsx') ? [readFileSync(new URL(e.name, d), 'utf8')] : []))
  const loose = walk(new URL('../web/src/', import.meta.url)).flatMap((s) => [...s.matchAll(/(\S+:)ring-\d+ ring-\[/g)].map((m) => m[0]))
  assert.deepEqual(loose, [])
})

test("the app's switch keeps its knob in the middle of its track", () => {
  // The review of #401: the track's padding moved from 3 to 4 onto the spacing scale, which left 20 for a 22 knob.
  const rows = readFileSync(new URL('../mobile/src/ui/rows.tsx', import.meta.url), 'utf8')
  const [track, knob] = [Number(rows.match(/const TRACK = (\d+)/)?.[1]), Number(rows.match(/const KNOB = (\d+)/)?.[1])]
  assert.ok(track > knob)
  assert.match(rows, /height: TRACK, borderRadius: RADIUS\.round, padding: \(TRACK - KNOB\) \/ 2/)
})

test("text inside a row with its own line height keeps that line height", async () => {
  // The review of #401: a scale size sets its own line height, so a group sender's name in a row of 20 came out 23.
  // Where a bracketed size became a scale size, it keeps the line height it inherited (`text-fine/[inherit]`).
  const bubble = readFileSync(new URL('../web/src/components/chat/bubble.tsx', import.meta.url), 'utf8')
  assert.ok((bubble.match(/text-(fine|small|body)\/\[inherit\]/g) ?? []).length >= 5)
  const { cn } = await import('../web/src/lib/utils.ts')
  assert.equal(cn('text-fine/[inherit]', 'text-[var(--chat-meta)]'), 'text-fine/[inherit] text-[var(--chat-meta)]')
})

test("the iPhone's jump to the newest messages finishes before its class is taken away", () => {
  // The review of #401: the landing animation went from 85 to 150 ms while the class was still removed after 120, so
  // the slide stopped at four fifths and the messages snapped the rest.
  const sheet = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
  const chat = readFileSync(new URL('../web/src/routes/chat.tsx', import.meta.url), 'utf8')
  assert.match(sheet, /\.chat-landed > \* \{ animation: chat-land var\(--motion-quick\)/)
  assert.match(chat, /s\.classList\.remove\('chat-landed'\), MOTION\.quick \+ \d+\)/)
})

test("the message menu's placement counts the paddings it is drawn with", () => {
  // The review of #401: the menu's paddings moved onto the scale but its placement still used the old ones, so on an
  // iPhone it reckoned the menu 6 pixels taller than it is and moved or clipped a message for nothing.
  const menu = readFileSync(new URL('../web/src/components/chat/menu.tsx', import.meta.url), 'utf8')
  const ios = menu.match(/const IOS = \{([^}]*)\}/)?.[1] ?? ''
  const num = (k: string) => Number(ios.match(new RegExp(`\\b${k}: ([\\d.]+)`))?.[1])
  assert.match(menu, /pb-2 pt-1 elevation-floating/)
  assert.deepEqual([num('padTop'), num('padBottom'), num('rule')], [4, 8, 16.33], 'pt-1, pb-2, and a rule of my-2 around 0.33')
  assert.match(menu, /const IOS_CELL = \(335 - 4 - /, 'the reaction bar starts 4 in (pl-1)')
  assert.match(menu, /const AND = \{[^}]*\bpad: 8,/, "Android's bar starts 8 in (pl-2)")
})
