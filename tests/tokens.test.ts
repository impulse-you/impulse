// shared/tokens.ts gives the Android app Impulse's palette. The web client keeps the same colours as CSS variables
// in web/src/styles.css. Written in two places, they are held equal here: a colour changed in one and not the
// other would give the app and the web two inks.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DARK, LIGHT, type Palette } from '../shared/tokens.ts'

const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
/** The colour variables set in one block of the stylesheet. */
function colours(block: string): Record<string, string> {
  return Object.fromEntries([...block.matchAll(/--color-([a-z-]+):\s*(#[0-9a-f]{6})\s*;/g)].map((m) => [m[1]!, m[2]!]))
}
const theme = colours(/@theme\s*\{([\s\S]*?)\n\}/.exec(css)![1]!)
const dark = colours(/html\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/.exec(css)![1]!)

test("the app's light and dark palettes are the web client's, colour for colour", () => {
  for (const [name, palette, sheet] of [['light', LIGHT, theme], ['dark', DARK, dark]] as Array<[string, Palette, Record<string, string>]>) {
    for (const [k, v] of Object.entries(palette)) assert.equal(v, sheet[kebab(k)], `${name} ${k}`)
    assert.deepEqual(Object.keys(sheet).sort(), Object.keys(palette).map(kebab).sort(), `${name}: every colour of the stylesheet is in the app's palette`)
  }
})
