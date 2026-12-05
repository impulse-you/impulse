// Where an account name or address may wrap on a phone: just after its @, so a long email keeps its two halves whole.
// A name with no @ (a GitHub username) has no such place and is shown as it is, never with an @ added (the owner,
// 2026-12-06). Relative imports only, so the tests can load it.

/** The two halves to show with a break between them, the first keeping the @; undefined when there is no @. */
export function atBreak(value: string): [string, string] | undefined {
  const at = value.indexOf('@')
  return at < 0 ? undefined : [value.slice(0, at + 1), value.slice(at + 1)]
}
