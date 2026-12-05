// What Settings says when connecting an account sends the person back with ?error= (src/connect/oauth.ts).
const SAID: Record<string, string> = {
  account: 'That link was made for another Impulse account, so nothing was connected. Sign in to that account to use it.',
  expired: 'That link has expired or was already used, so nothing was connected. Connect again below.',
  connect: "That account didn't connect, so nothing was saved. Please try again.",
}

/** The line for an ?error= a connect link came back with, or nothing for any other (no at the provider, say). */
export function connectError(search: string): string | undefined {
  const error = new URLSearchParams(search).get('error')
  return error && Object.hasOwn(SAID, error) ? SAID[error] : undefined
}
