// Where a note came from, in words a person reads, for their export (src/export/knows.ts).
/**
 * Where a note came from, in words: "you or Impulse in chat", the connected account it was read from, or for an
 * observation, the account it was noticed in. An observation keeps its account's provider as its subject
 * ("google"; "history" for the oldest, which came from Google too) and no source.
 */
export function fromWords(source: string | null, note: { kind?: string; subject?: string | null } = {}): string {
  if (!source && note.kind === 'observation') {
    const p = note.subject === 'history' || !note.subject ? 'google' : note.subject
    return `noticed in your ${p === 'google' ? 'Google' : p.charAt(0).toUpperCase() + p.slice(1)} account`
  }
  if (!source) return 'you or Impulse in chat'
  const [service, , ...account] = source.split(':')
  return `read from your ${service === 'google' ? 'Google' : service} account${account.length ? ` ${account.join(':')}` : ''}`
}
