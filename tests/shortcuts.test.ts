import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shortcutOf } from '../web/src/lib/shortcuts.ts'

const key = (code: string, o: { ctrl?: boolean; alt?: boolean; meta?: boolean; shift?: boolean; altGr?: boolean } = {}) => ({
  code,
  ctrlKey: !!o.ctrl,
  altKey: !!o.alt,
  metaKey: !!o.meta,
  shiftKey: !!o.shift,
  getModifierState: (k: string) => k === 'AltGraph' && !!o.altGr,
})

test('Ctrl+Alt on Windows and Linux, Cmd+Ctrl on a Mac, read from the key', () => {
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true }), false), 'N')
  assert.equal(shortcutOf(key('KeyU', { ctrl: true, alt: true, shift: true }), false), 'shift+U')
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, meta: true }), true), 'N')
  assert.equal(shortcutOf(key('KeyN', { ctrl: true }), false), undefined)
})

test('AltGr typing a letter (€, ę, ń) is not a shortcut', () => {
  assert.equal(shortcutOf(key('KeyE', { ctrl: true, alt: true, altGr: true }), false), undefined)
  assert.equal(shortcutOf(key('KeyE', { ctrl: true, alt: true, shift: true, altGr: true }), false), undefined)
})
