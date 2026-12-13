// Impulse's own addresses for the two kinds of link people pass around (R14.15),
// as Instinct has files.instinct.com and invite.instinct.com:
//
//   files.impulse.you/<id>-<title>   a page Impulse made
//   invite.impulse.you/j/<token>     an invitation to someone's trusted people
//
// Each host answers only its own kind of link: no workspace, no API, and no
// sign-in. The session cookie belongs to the app's host alone and is never sent
// here, which is the point for pages: what the agent wrote is kept off the
// signed-in origin. So a private page, and anything that needs to know who is
// asking (the owner's Share button, sending a request to connect), is handed on
// to the app's host. Until FILES_URL and INVITE_URL are set, links stay on the
// app's host as before.
import type { IncomingMessage } from 'node:http'
import { config } from '../config.ts'
import { appLink } from '../agent/outbox.ts'

const base = (url: string | undefined) => (url && new URL(url).host !== new URL(config.publicUrl).host ? url.replace(/\/$/, '') : undefined)
export const filesBase = () => base(process.env.FILES_URL)
export const inviteBase = () => base(process.env.INVITE_URL)

/** Which of Impulse's hosts a request came to. */
export function hostOf(req: IncomingMessage): 'files' | 'invite' | 'app' {
  const host = String(req.headers.host ?? '').toLowerCase()
  const is = (b: string | undefined) => !!b && new URL(b).host === host
  return is(filesBase()) ? 'files' : is(inviteBase()) ? 'invite' : 'app'
}

/** A page title as the readable tail of its link: "A 7-day meal plan" becomes "a-7-day-meal-plan". Plain letters only; nothing when the title has none. */
export function slug(title: string): string {
  return title.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '')
}

/**
 * The link to a page: on the files host, with its title in it, when that host is set up; else on the app. A page
 * Impulse made unasked carries no title in its link, since the message carrying it may light up a locked screen.
 */
export function pageLink(page: { id: string; title: string; madeUnasked?: boolean }): string {
  const b = filesBase()
  if (!b) return appLink(`/p/${page.id}`)
  const tail = page.madeUnasked ? '' : slug(page.title)
  return `${b}/${page.id}${tail ? `-${tail}` : ''}`
}

/** The page ids a files-host address may mean: the whole of it, or its first 8 characters when a title follows. */
export function pageIdsIn(pathname: string): string[] {
  const seg = /^\/([^/]+)\/?$/.exec(pathname)?.[1]
  if (!seg) return []
  return seg.length > 8 && seg[8] === '-' ? [seg.slice(0, 8), seg] : [seg]
}

/** The link that invites someone to a person's trusted people. */
export function trustedLink(token: string): string {
  const b = inviteBase()
  return b ? `${b}/j/${token}` : appLink(`/c/${token}`)
}
