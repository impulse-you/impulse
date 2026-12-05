// A message where it has one line (a quoted reply, a starred message): its own words, or else what it is, as WhatsApp
// names them. A photo, a video, a document by its name, a voice message, a place by its name, an email by its
// subject. The same rule as the server's labelOf (src/gateway/adapters/app.ts), which names the stored copy, so a
// reply's quote shown at once keeps its words when the stored one arrives (tests/liblabel.test.ts holds them equal).
// Relative, not '@/', so the tests can load it beside the server's.
import type { ChatItem } from './chat.ts'

export type Labelled = Pick<ChatItem, 'kind'> & Partial<Pick<ChatItem, 'text' | 'files' | 'location' | 'email'>>

export function labelOf(i: Labelled): string {
  if (i.kind === 'voice') return 'Voice message'
  if (i.kind === 'location') return i.location?.label ?? 'Location'
  if (i.kind === 'email') return i.email?.subject ?? 'Email'
  const f = i.files?.[0]
  return i.text || (!f ? '' : /^image\//.test(f.mime) ? 'Photo' : /^video\//.test(f.mime) ? 'Video' : f.name || 'Document')
}
