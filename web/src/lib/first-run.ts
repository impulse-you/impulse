// Where a new account goes once its profile is saved. Only a new account passes through the profile.

/**
 * Say hi to Impulse, at the top of Settings, so they start on the app they message (owner, 2026-12-05: WhatsApp,
 * iMessage or Telegram first, the in-app chat second). A same-site link they were following is kept (an invite, a
 * group's join link, a connect or secure link, a page of the app). The start of the app and the in-app chat are
 * not, so an installed phone is not sent into the chat either. Nothing is offered on the way: Google is connected
 * from Settings, under Connectors, when they want it (owner, 2026-12-12).
 */
export function afterProfile(next: unknown): string {
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/settings'
  if (/^\/(\?|#|$)/.test(next) || /^\/chats?(\/(?!join\/)|$|\?|#)/.test(next)) return '/settings'
  return next
}
