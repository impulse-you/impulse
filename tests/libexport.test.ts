// lib/data-export.ts: what /settings/export says about the person's exports, in plain words.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expiresLine, historyLine, opensOutside, pageState, sizeWords, type ExportView } from '../web/src/lib/data-export.ts'
import { checkTitle, codeSentLine } from '../web/src/lib/phone.ts'

const e = (o: Partial<ExportView>): ExportView => ({ id: 'x', status: 'ready', createdAt: '2026-12-06T10:00:00Z', readyAt: '2026-12-06T10:05:00Z', expiresAt: '2026-12-13T10:05:00Z', size: 4_404_019, ...o })

test('the page is in one state at a time: nothing yet, preparing, ready or failed (an expired one is nothing yet)', () => {
  assert.equal(pageState(undefined), 'none')
  assert.equal(pageState({ current: null, history: [] }), 'none')
  for (const s of ['preparing', 'ready', 'failed'] as const) assert.equal(pageState({ current: e({ status: s }), history: [] }), s)
  assert.equal(pageState({ current: e({ status: 'expired' }), history: [] }), 'none')
})

test('dates, sizes and the history read as plain words, with no colons, semicolons or em dashes', () => {
  assert.equal(expiresLine(e({}), 'Asia/Kolkata'), 'Expires Dec 13, 2026, 3:35 PM')
  assert.equal(expiresLine(e({ expiresAt: null })), '')
  assert.deepEqual([sizeWords(null), sizeWords(500), sizeWords(2048), sizeWords(4_404_019), sizeWords(3 * 1024 ** 3)], ['', '500 bytes', '2.0 KB', '4.2 MB', '3.0 GB'])
  assert.deepEqual(historyLine(e({}), 'UTC'), { title: 'Dec 6, 2026, 10:00 AM', detail: 'Ready · expires Dec 13, 2026 · 4.2 MB' })
  assert.deepEqual(historyLine(e({ status: 'expired' }), 'UTC').detail, 'Expired · expired Dec 13, 2026 · 4.2 MB')
  assert.deepEqual(historyLine(e({ status: 'failed', expiresAt: null, size: null }), 'UTC').detail, 'Failed')
  assert.deepEqual(historyLine(e({ status: 'preparing', expiresAt: null, size: null }), 'UTC').detail, 'Preparing')
  for (const s of ['preparing', 'ready', 'failed', 'expired'] as const) assert.doesNotMatch(historyLine(e({ status: s }), 'UTC').detail, /[;—]|:(?!\d)/)
})

test('the code dialog names where to look, and only the installed app on a phone opens the download outside', () => {
  assert.equal(checkTitle('whatsapp'), 'Check WhatsApp')
  assert.equal(checkTitle('sms'), 'Check your texts')
  assert.equal(checkTitle('dev'), 'Enter your code')
  assert.equal(codeSentLine('whatsapp', '+91 98000 00401'), 'We sent a 6-digit code on WhatsApp to +91\u00a098000\u00a000401.', 'the sentence under it is sign-in\'s own')
  assert.equal(opensOutside({ installed: true, phone: true }), true)
  assert.equal(opensOutside({ installed: false, phone: true }), false)
  assert.equal(opensOutside({ installed: true, phone: false }), false)
})

test('What Impulse knows labels the profile and the notes on how they deal with Impulse, and the export uses the same words', async () => {
  const { groupNotes, noteView } = await import('../web/src/lib/your-data.ts')
  const n = (kind: string, text: string, subject: string | null = null) => ({ id: kind, kind, subject, text, updatedAt: '' })
  const groups = groupNotes([n('style', 'Checks the total before any payment', 'payments'), n('profile', 'Sam runs a bakery in Pune, in their words.'), n('fact', 'Lives in Pune')])
  assert.deepEqual(groups.map((g) => g.title), ['About you', 'Facts about you', 'How you deal with Impulse'])
  assert.deepEqual(noteView(n('profile', 'Sam runs a bakery in Pune, in their words.')), { title: 'Your profile', detail: 'Sam runs a bakery in Pune, in their words.' })
  assert.deepEqual(noteView(n('style', 'Checks the total before any payment', 'payments')), { title: 'Payments', detail: 'Checks the total before any payment' })
  const { readFileSync } = await import('node:fs')
  assert.match(readFileSync(new URL('../src/export/knows.ts', import.meta.url), 'utf8'), /title: 'How you deal with Impulse'/)
})
