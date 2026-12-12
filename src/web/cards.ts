// The card a chat app draws for one of the app's own links (R14.14). An invite
// link and a trusted-people link are made to be pasted into a chat: without
// these tags the card said only "Impulse" and described the workspace, which
// tells the person receiving it nothing about what the link is.
import { LIGHT } from '../../shared/tokens.ts'
import { eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { invites, users } from '../db/schema.ts'
import { linkOwner } from '../people/people.ts'
import { appLink } from '../agent/outbox.ts'
import { trustedLink } from './hosts.ts'

type Card = { title: string; text: string; image: string; /** The link the card is for, when it is not the address being asked. */ url?: string }
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)
const first = (name: string | null | undefined) => name?.trim().split(/\s+/)[0] || undefined

/** The card for an address, when it is a link meant to be shared. A link that is unknown or used up still gets a card: the page says what is wrong. */
export async function linkCard(pathname: string): Promise<Card | undefined> {
  const invite = /^\/invite\/([^/]+)\/?$/.exec(pathname)
  if (invite) {
    const [row] = await orm().select({ name: users.name }).from(invites).leftJoin(users, eq(users.id, invites.ownerId)).where(eq(invites.code, invite[1]!))
    const from = first(row?.name)
    return { title: from ? `${from} invited you to Impulse` : 'You’re invited to Impulse', text: 'An assistant you text. It gets things done. Sign up with your phone number to get started.', image: '/brand/invite-card.png?v=2' }
  }
  const trusted = /^\/c\/([^/]+)\/?$/.exec(pathname)
  if (trusted) {
    const who = first((await linkOwner(trusted[1]!))?.name)
    // The picture is drawn by scripts/brand-cards.ts. Its address changes with it (?v=), so chat apps and the
    // edge, which keep a picture by its address, show the new one.
    return { title: who ? `Join as ${who}’s trusted contact on Impulse` : 'Join as my trusted contact on Impulse', text: `So your Impulse and ${who ? `${who}’s` : 'theirs'} can sort things out between you. They find times, share plans and pass messages. Open the link to send a request.`, image: '/brand/trusted-card.png?v=3', url: trustedLink(trusted[1]!) }
  }
  return undefined
}

/** A card's tags, for the link at `url`. */
export function cardTags(card: Card, url: string): string {
  return `<meta name="description" content="${esc(card.text)}"><meta property="og:type" content="website"><meta property="og:site_name" content="Impulse"><meta property="og:title" content="${esc(card.title)}"><meta property="og:description" content="${esc(card.text)}"><meta property="og:url" content="${esc(url)}"><meta property="og:image" content="${appLink(card.image)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">`
}

/** Puts a card's tags into the app's page, in place of the workspace's own description. */
export function withCard(html: string, card: Card, pathname: string): string {
  return html.replace(/<meta name="description"[^>]*>\s*/i, '').replace('</head>', `${cardTags(card, card.url ?? appLink(pathname))}</head>`)
}

/**
 * What the invite host answers for a trusted-people link: the card a chat app reads, and for a person the
 * same link on the app's host, where they are known and the request can be sent. No script: the browser is
 * told to go on by the page itself.
 */
export async function invitePage(token: string, url: string): Promise<string> {
  const card = (await linkCard(`/c/${token}`))!
  const to = appLink(`/c/${encodeURIComponent(token)}`)
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(card.title)}</title>${cardTags(card, url)}<meta http-equiv="refresh" content="0;url=${esc(to)}"><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:${LIGHT.paper};color:${LIGHT.ink};font:16px/1.5 ui-sans-serif,system-ui,sans-serif}a{color:inherit}</style></head><body><a href="${esc(to)}">Continue to Impulse</a></body></html>`
}
