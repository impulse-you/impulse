// What a message is called where it has one line (a quoted reply, a starred message, a notification). The rule is
// one function in shared/label.ts, read by the web client and the server: it used to be written twice, and a reply's
// quote changed its words when the stored copy replaced the one shown at once ("Voice note", then "Voice message").
// Each case is put to both addresses, so neither can be given a copy of its own again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { labelOf } from '../web/src/lib/label.ts'
import { labelOf as serverLabelOf } from '../src/gateway/adapters/app.ts'
import type { ChatFile, ChatItem } from '../web/src/lib/chat.ts'

type Case = Pick<ChatItem, 'kind'> & Partial<Pick<ChatItem, 'text' | 'files' | 'location' | 'email'>>
const file = (mime: string, name?: string): ChatFile => ({ url: 'blob:x', mime, ...(name !== undefined ? { name } : {}) })

const cases: Array<[Case, string]> = [
  [{ kind: 'text', text: 'Dinner at 8?' }, 'Dinner at 8?'],
  [{ kind: 'text', text: '' }, ''],
  [{ kind: 'text', text: 'Look', files: [file('image/jpeg', 'a.jpg')] }, 'Look'],
  [{ kind: 'text', text: '', files: [file('image/jpeg', 'a.jpg')] }, 'Photo'],
  [{ kind: 'text', text: '', files: [file('video/mp4', 'b.mp4')] }, 'Video'],
  [{ kind: 'text', text: '', files: [file('application/pdf', 'Ticket.pdf')] }, 'Ticket.pdf'],
  [{ kind: 'text', text: '', files: [file('application/pdf')] }, 'Document'],
  [{ kind: 'text', text: '', files: [file('application/pdf', '')] }, 'Document'],
  [{ kind: 'text', text: '', files: [file('application/zip', 'x.zip'), file('image/png', 'y.png')] }, 'x.zip'],
  [{ kind: 'voice', text: '' }, 'Voice message'],
  [{ kind: 'voice', text: 'what the note said' }, 'Voice message'],
  [{ kind: 'location', text: '', location: { lat: 1, lon: 2, label: 'Blue Tokai' } }, 'Blue Tokai'],
  [{ kind: 'location', text: '', location: { lat: 1, lon: 2 } }, 'Location'],
  [{ kind: 'location', text: '' }, 'Location'],
  [{ kind: 'email', text: 'The body', email: { subject: 'Your booking', who: 'a@b.example' } }, 'Your booking'],
  [{ kind: 'email', text: 'The body' }, 'Email'],
]

test('a message is named on the phone exactly as the server names its stored copy', () => {
  for (const [c, want] of cases) {
    assert.equal(labelOf(c), want, JSON.stringify(c))
    assert.equal(serverLabelOf(c), want, `server: ${JSON.stringify(c)}`)
  }
})
