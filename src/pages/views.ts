// View links (R13.12): a page Impulse made unasked is private, so a tap on its link in WhatsApp, SMS, iMessage,
// Telegram or mail would meet a sign-in. As such a message goes out, each link in it to one of the person's own pages
// made unasked becomes a fresh read-only link, /v/<token>: it opens that one page, many times, for VIEW_DAYS, and
// makes no session (AGENTS: never a link that signs a browser in without asking whose account it is). After that it
// leads to /p/<id>, which asks them to sign in. A chat app's link reader is shown nothing of the page.
import { and, eq, gt, inArray, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { pageViews, pages as pagesTable, tasks as tasksTable } from '../db/schema.ts'
import { hashToken, newToken } from '../web/tokens.ts'
import { appLink } from '../agent/outbox.ts'
import { filesBase } from '../web/hosts.ts'

export const VIEW_DAYS = 7

/** The programs chat apps send to read a link for its card. They are shown nothing of a private page. */
export const LINK_READER = /WhatsApp|facebookexternalhit|Facebot|Twitterbot|TelegramBot|Slackbot|Discordbot|LinkedInBot|SkypeUriPreview|Applebot|Googlebot|bingbot|Iframely|redditbot|Pinterest|vkShare|Embedly|preview/i

/** A new view link to one page or task of theirs. */
export async function viewLink(userId: string, target: { pageId: string } | { taskId: string }, now = new Date()): Promise<string> {
  const token = newToken()
  await orm().insert(pageViews).values({ tokenHash: hashToken(token), userId, ...('pageId' in target ? { pageId: target.pageId } : { taskId: target.taskId }), expiresAt: new Date(now.getTime() + VIEW_DAYS * 86_400_000) })
  return appLink(`/v/${token}`)
}

/** What a view link opens, while it may still be used. */
export async function openView(token: string): Promise<{ userId: string; pageId: string | null; taskId: string | null } | undefined> {
  const [r] = await orm().select({ userId: pageViews.userId, pageId: pageViews.pageId, taskId: pageViews.taskId }).from(pageViews).where(and(eq(pageViews.tokenHash, hashToken(token)), gt(pageViews.expiresAt, sql`now()`)))
  return r
}

/** What an expired view link once opened, to send the tap on to the address that asks for a sign-in. */
export async function expiredView(token: string): Promise<{ pageId: string | null; taskId: string | null } | undefined> {
  const [r] = await orm().select({ pageId: pageViews.pageId, taskId: pageViews.taskId }).from(pageViews).where(eq(pageViews.tokenHash, hashToken(token)))
  return r
}

/** "Only me": every view link to this page stops working at once. */
export async function revokeViews(pageId: string): Promise<void> {
  await orm().delete(pageViews).where(eq(pageViews.pageId, pageId))
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Each link to one of their own tasks (/t/<id>) as a view link of its own. */
async function withTaskLinks(userId: string, text: string, app: string, now: Date): Promise<string> {
  const found = new RegExp(`${app}/t/([\\w-]{8,64})(?![\\w-])`, 'g')
  const ids = [...new Set([...text.matchAll(found)].map((m) => m[1]!))]
  if (!ids.length) return text
  const mine = new Set((await orm().select({ id: tasksTable.id }).from(tasksTable).where(and(eq(tasksTable.userId, userId), inArray(tasksTable.id, ids)))).map((r) => r.id))
  const links = new Map<string, string>()
  for (const id of mine) links.set(id, await viewLink(userId, { taskId: id }, now))
  return text.replace(found, (whole, id: string) => links.get(id) ?? whole)
}

/**
 * The text of a message to go out on a channel other than the app, with each link to one of this person's own pages
 * made unasked (and still private), and to their own tasks, turned into a view link. Any other link is left as it is.
 */
export async function withViewLinks(userId: string, text: string, now = new Date()): Promise<string> {
  const app = esc(appLink('/').replace(/\/$/, ''))
  text = await withTaskLinks(userId, text, app, now)
  const files = filesBase()
  const found = new RegExp(`${app}/p/([\\w-]{8})(?![\\w-])${files ? `|${esc(files.replace(/\/$/, ''))}/([\\w-]{8})(?:-[a-z0-9-]*)?(?![\\w-])` : ''}`, 'g')
  const hits = [...text.matchAll(found)]
  if (!hits.length) return text
  const ids = [...new Set(hits.map((m) => (m[1] ?? m[2])!))]
  const mine = new Set((await orm().select({ id: pagesTable.id }).from(pagesTable).where(and(eq(pagesTable.userId, userId), eq(pagesTable.madeUnasked, true), eq(pagesTable.isPublic, false), inArray(pagesTable.id, ids)))).map((r) => r.id))
  if (!mine.size) return text
  const links = new Map<string, string>()
  for (const id of mine) links.set(id, await viewLink(userId, { pageId: id }, now))
  return text.replace(found, (whole, a?: string, b?: string) => links.get((a ?? b)!) ?? whole)
}
