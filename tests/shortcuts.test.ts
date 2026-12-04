import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shortcutOf } from '../web/src/lib/shortcuts.ts'

const key = (code: string, o: { ctrl?: boolean; alt?: boolean; meta?: boolean; shift?: boolean; altGr?: boolean; typed?: string } = {}) => ({
  code,
  key: o.typed ?? (o.shift ? code.slice(3) : code.slice(3).toLowerCase()),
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
  assert.equal(shortcutOf(key('KeyE', { ctrl: true, alt: true, altGr: true, typed: '€' }), false), undefined)
  assert.equal(shortcutOf(key('KeyE', { ctrl: true, alt: true, shift: true, altGr: true, typed: 'Ę' }), false), undefined)
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true, altGr: true, typed: 'ń' }), false), undefined)
})

test('Ctrl+Alt read as AltGr (Windows, a German keyboard) is still a shortcut when the key types its own letter', () => {
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true, altGr: true }), false), 'N')
  assert.equal(shortcutOf(key('KeyU', { ctrl: true, alt: true, shift: true, altGr: true }), false), 'shift+U')
  // A key that types nothing extra with AltGr reports a dead or empty key: still the shortcut.
  assert.equal(shortcutOf(key('KeyM', { ctrl: true, alt: true, altGr: true, typed: 'Unidentified' }), false), 'M')
})

test('Ctrl+Alt read as AltGr on a Russian, Greek or Hindi keyboard, giving its own script\'s letter, is still a shortcut', () => {
  assert.equal(shortcutOf(key('KeyU', { ctrl: true, alt: true, shift: true, altGr: true, typed: 'Г' }), false), 'shift+U')
  assert.equal(shortcutOf(key('KeyN', { ctrl: true, alt: true, altGr: true, typed: 'ν' }), false), 'N')
  assert.equal(shortcutOf(key('KeyE', { ctrl: true, alt: true, altGr: true, typed: 'ा' }), false), 'E')
})
