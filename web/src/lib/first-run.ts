// The step after the profile: connecting Google (routes/connect-google.tsx). Only a new account passes through
// the profile, so only a new account is offered it, and where they were going (?next=) is kept through it.
export const STEP = '/connect-google'
const isStep = (path: string) => path === STEP || path.startsWith(`${STEP}?`) || path.startsWith(`${STEP}/`)

/** Where they were going, as the step passes it on: a same-site path, never the step itself. */
export function stepNext(next: unknown): string | undefined {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return undefined
  return isStep(next) ? undefined : next
}

/** The step's own address, carrying where they were going. */
export const stepPath = (next?: string) => (next ? `${STEP}?next=${encodeURIComponent(next)}` : STEP)

/**
 * Where a new person goes on to from the step, connected or not: Say hi to Impulse, at the top of Settings, so they
 * start on the app they message (owner, 2026-12-05: WhatsApp, iMessage or Telegram first, the in-app chat second).
 * A link they were following is kept (an invite, a group's join link, a connect or secure link, a page of the app);
 * the start of the app and the in-app chat are not, so an installed phone is not sent into the chat either.
 */
export function afterStep(next: string | undefined): string {
  const to = stepNext(next)
  if (!to || /^\/(\?|#|$)/.test(to) || /^\/chats?(\/(?!join\/)|$|\?|#)/.test(to)) return '/settings'
  return to
}

/**
 * Where a new profile goes once saved: the step. Someone already on their way to connect an account (a link
 * from chat) goes straight there instead, or Google would be offered twice; a step address is used as it is.
 */
export function afterProfile(next: string | undefined): string {
  if (next?.startsWith('/api/connect/')) return next
  if (next && isStep(next)) return next
  return stepPath(stepNext(next))
}
