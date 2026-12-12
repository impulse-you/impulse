// A message where it has one line (a row on the chat list, a quoted reply, a notification): its own words, or else
// what it is, as WhatsApp names them. A photo, a video, a document by its name, a voice message, a place by its
// name, an email by its subject. One rule in one place, read by the server (the stored copy, the notification) and
// by each client (the copy shown at once), so the list, the quote and the notification never call one thing two
// names. It once drifted: a reply's quote said "Voice note", then "Voice message" when the stored copy arrived.

/** What labelOf reads of a message: fields of a ChatItem (shared/chat.ts), which a message being sent can fill too. */
export interface Labelled { kind: string; text?: string; files?: ReadonlyArray<{ mime?: unknown; name?: unknown }>; location?: { label?: string }; email?: { subject: string } }

export function labelOf(i: Labelled): string {
  if (i.kind === 'voice') return 'Voice message'
  if (i.kind === 'location') return i.location?.label ?? 'Location'
  if (i.kind === 'email') return i.email?.subject ?? 'Email'
  const f = i.files?.[0]
  const mime = typeof f?.mime === 'string' ? f.mime : ''
  return i.text || (!f ? '' : /^image\//.test(mime) ? 'Photo' : /^video\//.test(mime) ? 'Video' : (typeof f.name === 'string' && f.name) || 'Document')
}
