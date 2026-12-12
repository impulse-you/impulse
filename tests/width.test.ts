// The width at which the web app goes from one screen at a time to the list beside the conversation is one number
// (web/src/lib/width.ts). The stylesheet names it as its `sm` breakpoint and in two rules of its own. Written in two
// languages, they are held equal here, and no code names a width of its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { PHONE, SPLIT_FROM, WIDE } from '../web/src/lib/width.ts'

const root = new URL('..', import.meta.url).pathname
const css = readFileSync(root + 'web/src/styles.css', 'utf8')

test('a tablet held upright is laid out as a phone, and on its side as a computer', () => {
  // Upright tablets are 744 to 834 wide, and the narrowest on its side is 1024.
  assert.ok(SPLIT_FROM > 834 && SPLIT_FROM <= 1024, String(SPLIT_FROM))
  assert.equal(PHONE, `(max-width: ${SPLIT_FROM - 1}px)`)
  assert.equal(WIDE, `(min-width: ${SPLIT_FROM}px)`)
})

test("the stylesheet's breakpoint is the same width", () => {
  const sm = /--breakpoint-sm:\s*([\d.]+)rem;/.exec(css)
  assert.ok(sm, 'the sm breakpoint is set in @theme')
  assert.equal(Number(sm![1]) * 16, SPLIT_FROM)
  assert.ok(css.includes(`@media (max-width: ${SPLIT_FROM - 1}px)`) && css.includes(`@media (min-width: ${SPLIT_FROM}px)`), 'the stylesheet\'s own two rules use it')
})

test('nothing names the old width, or a width of its own for this', () => {
  const files = (dir: string): string[] => readdirSync(root + dir).flatMap((n) => (statSync(`${root}${dir}/${n}`).isDirectory() ? files(`${dir}/${n}`) : /\.(ts|tsx|css)$/.test(n) ? [`${dir}/${n}`] : []))
  const kept = files('web/src').filter((p) => p !== 'web/src/lib/width.ts' && /\b(639|640)px\b/.test(readFileSync(root + p, 'utf8')))
  assert.deepEqual(kept, [])
})
