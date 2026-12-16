// The workspace's account endpoints: settings, invites, deletion.
import { drainWaitlist, letsInNow, newAccountsOpen, room, signupOpen } from './admit.ts'
import { onTick } from '../worker.ts'
import { route, json, body, type Ctx } from '../server.ts'
import { AuthError } from './auth.ts'
import { and, eq } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import { invites, users } from '../db/schema.ts'
import { brokenAccounts, connectedAccess, connectedAccounts } from '../connect/oauth.ts'
import { deleteAccount, deleteImportedData, updateAccount } from './account.ts'
import { appLink } from '../agent/outbox.ts'
import { newMailbox } from './tokens.ts'
import { config } from '../config.ts'
import type { User } from '../db/repo.ts'
import { catalog } from '../connect/catalog.ts'
import { usage } from '../agent/usage.ts'
import { identities } from '../db/repo.ts'
import { numbers } from '../gateway/numbers.ts'
import { createLink } from '../agent/links.ts'
import { pages } from '../pages/pages.ts'
import { revokeViews, viewsUntil } from '../pages/views.ts'
import { openToAll, usesHelper } from '../pages/store.ts'
import { pageLink } from './hosts.ts'
import { ACCENT_NAMES, accentNameFor } from '../voice/accent.ts'
import { engine } from '../voice/tts.ts'
import { accentOf, chooseVoice, findVoice, voiceChoice, voices } from '../voice/voices.ts'
import { voiceSample } from '../voice/notes.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

route('POST', '/api/me', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ name?: string; trainingOptIn?: boolean; connectionsOn?: boolean; timeZone?: string; autopayLimit?: number }>(ctx)
  try {
    await updateAccount(u.id, b)
  } catch (e) {
    throw new AuthError(String((e as Error).message))
  }
  json(res, 200, { ok: true })
})

/**
 * The person's invite link (made on first ask): friends who open it skip the waitlist (R1.7). It takes any
 * number of people. Sign-up is open, so an invite is a way to share Impulse, not a scarce place in it; only a
 * campaign link has a cap. `used` is how many people have joined with it.
 */
export async function inviteFor(userId: string): Promise<{ link: string; used: number; open: boolean }> {
  let [row] = await orm().select({ code: invites.code, used: invites.used }).from(invites).where(and(eq(invites.ownerId, userId), eq(invites.kind, 'user')))
  if (!row) {
    const code = newMailbox() + newMailbox()
    await orm().insert(invites).values({ code, kind: 'user', ownerId: userId })
    row = { code, used: 0 }
  }
  return { link: appLink(`/invite/${row.code}`), used: row.used, open: signupOpen() }
}

route('GET', '/api/invites', async (_req, res, ctx) => {
  json(res, 200, await inviteFor(me(ctx).id))
})

/** What an invite link says before sign-in: whose it is and whether it has room (R1.8). */
route('GET', '/api/invites/:code', async (_req, res, ctx) => {
  const [row] = await orm()
    .select({ used: invites.used, capacity: invites.capacity, kind: invites.kind, name: users.name })
    .from(invites)
    .leftJoin(users, eq(users.id, invites.ownerId))
    .where(eq(invites.code, ctx.params.code!))
  if (!row) return json(res, 404, { error: 'This invite link is not valid.' })
  // A person's own link never runs out; a campaign link stops at its cap.
  if (!newAccountsOpen()) return json(res, 200, { state: 'closed', from: row.name?.split(' ')[0] ?? null, signup: false })
  const state = row.kind !== 'user' && row.used >= row.capacity ? 'referral_limit' : (await room()) <= 0 ? 'at_capacity' : 'open'
  // signup: whether someone can get in without this invite (sign-up is open and there is room).
  json(res, 200, { state, from: row.name?.split(' ')[0] ?? null, signup: await letsInNow() })
})

/** How many files one page of the list holds, unless fewer are asked for. */
const FILES_PAGE = 30

/**
 * The files Impulse has made for the signed-in person, newest first (issue #348): the Android app lists them in
 * Settings. Each carries the link that opens it, and whether that link is open to anyone or theirs alone.
 */
route('GET', '/api/pages', async (_req, res, ctx) => {
  const u = me(ctx)
  const asked = ctx.url.searchParams.get('before')
  const before = asked ? new Date(asked) : undefined
  if (before && Number.isNaN(before.getTime())) throw new AuthError('Bad request.')
  const n = Number(ctx.url.searchParams.get('limit'))
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, FILES_PAGE) : FILES_PAGE
  const { rows, more } = await pages.page(u.id, { ...(before ? { before } : {}), limit })
  json(res, 200, { items: rows.map((p) => ({ id: p.id, title: p.title, at: p.updatedAt.toISOString(), kind: p.kind, public: openToAll(p), link: pageLink(p) })), more })
})

// Who may open a page Impulse made for them (R13.8): only its owner sees or changes this.
route('GET', '/api/pages/:id', async (_req, res, ctx) => {
  const page = await pages.byId(ctx.params.id!)
  if (!page || page.userId !== me(ctx).id) return json(res, 404, { error: 'This page isn’t here.' })
  // A hotel guide closes to everyone but its owner at check-in, whatever is chosen here: the page says when.
  const closes = page.kind === 'guide' && page.publicUntil ? { closesAt: page.publicUntil.toISOString(), closed: Date.now() >= page.publicUntil.getTime() } : {}
  // Whether people fill it in (a checklist, a splitter), so the owner may lock it, and whether it is locked.
  const interactive = page.kind !== 'guide' && usesHelper((await pages.html(page).catch(() => undefined)) ?? '')
  // Links sent in messages that still open it without a sign-in (pages/views.ts), so "only me" is said truthfully.
  const views = page.isPublic ? undefined : await viewsUntil(page.id)
  json(res, 200, { title: page.title, public: page.isPublic, link: pageLink(page), interactive, locked: page.dataLocked, ...closes, ...(views ? { viewsUntil: views.toISOString() } : {}) })
})

route('POST', '/api/pages/:id', async (_req, res, ctx) => {
  const u = me(ctx)
  const page = await pages.byId(ctx.params.id!)
  if (!page || page.userId !== u.id) return json(res, 404, { error: 'This page isn’t here.' })
  const b = body<{ public?: unknown; locked?: unknown; views?: unknown }>(ctx)
  if (b.views === 'off') {
    await revokeViews(page.id)
    return json(res, 200, { views: 'off' })
  }
  if (typeof b.locked === 'boolean') {
    await pages.update(u.id, page.id, { dataLocked: b.locked })
    return json(res, 200, { locked: b.locked })
  }
  if (typeof b.public !== 'boolean') return json(res, 400, { error: 'Say who can open it.' })
  await pages.update(u.id, page.id, { isPublic: b.public })
  json(res, 200, { public: b.public })
})

/** The accounts a person can connect, and which they have. */
export async function connectorList(userId: string) {
  const [have, access, broken] = await Promise.all([connectedAccounts(userId), connectedAccess(userId), brokenAccounts(userId)])
  // `access` says, for each account, which parts of it the person allowed (Gmail, Calendar and so on), and
  // `broken` which accounts no longer let Impulse in, to be connected again ("" when the provider names none).
  return { connectors: catalog().map((c) => ({ ...c, connected: have.has(c.id), accounts: (have.get(c.id) ?? []).filter(Boolean), access: access.get(c.id) ?? {}, broken: broken.get(c.id) ?? [] })) }
}

route('GET', '/api/connectors', async (_req, res, ctx) => {
  json(res, 200, await connectorList(me(ctx).id))
})

// Linking an iCloud email takes two codes now, as in Instinct (web/icloud.ts).

/**
 * "Connect WhatsApp" (R1.11). From the account's own number a plain greeting
 * is enough, because WhatsApp tells us the sender's number. Only a different
 * number needs a one-time code in the first message.
 */
route('POST', '/api/me/connect-channel', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ channel?: string; otherNumber?: boolean }>(ctx)
  const channel = String(b.channel ?? '')
  if (channel !== 'whatsapp') throw new AuthError('Only WhatsApp can be connected this way.')
  const n = await numbers()
  if (!n.whatsapp) throw new AuthError('WhatsApp is not available yet.', 503)
  const to = `https://wa.me/${n.whatsapp.replace(/\D/g, '')}?text=`
  if (!b.otherNumber) return json(res, 200, { link: to + encodeURIComponent('Hey Impulse!') })
  const token = (await createLink(u.id, 'connect_channel', { channel }, { ttlMs: 30 * 60_000 })).token
  json(res, 200, { link: to + encodeURIComponent(`Hey Impulse! Connect me ${token}`) })
})

// Voice notes (voice/voices.ts): the voices there are, the person's choice of voice and accent, and a short sample
// of each voice to play before choosing.
route('GET', '/api/voices', async (_req, res, ctx) => {
  const u = me(ctx)
  const c = voiceChoice(u)
  json(res, 200, { voices: voices(), chosen: c.voice ?? engine().defaultVoice(), default: engine().defaultVoice(), accent: c.accent ?? null, accents: ACCENT_NAMES, localAccent: accentNameFor(u.country, u.phone) ?? null })
})

route('POST', '/api/voices', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ voice?: unknown; accent?: unknown }>(ctx)
  const r = await chooseVoice(u.id, { voice: b.voice, accent: b.accent })
  if (!r.ok) return json(res, 400, { error: r.message })
  json(res, 200, { ok: true })
})

/**
 * A sample in the accent their notes are spoken in, so they hear what they will get. It answers with a redirect to
 * the stored file, so the page can set this address on an audio element and play it within the tap: a phone may
 * refuse to play once the tap is seconds old, and the first time a sample is asked for it takes a few seconds to make.
 */
route('GET', '/api/voices/:voice/sample', async (_req, res, ctx) => {
  const u = me(ctx)
  const v = findVoice(decodeURIComponent(ctx.params.voice!))
  if (!v) return json(res, 400, { error: 'There is no such voice.' })
  res.writeHead(302, { location: await voiceSample(v.id, accentOf(u)), 'cache-control': 'no-store' }).end()
})

route('GET', '/api/usage', async (_req, res, ctx) => {
  json(res, 200, await usage(me(ctx)))
})

route('POST', '/api/me/delete-imported', async (_req, res, ctx) => {
  await deleteImportedData(me(ctx).id)
  json(res, 200, { ok: true })
})

route('POST', '/api/me/delete', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = body<{ confirm?: string }>(ctx)
  if (b.confirm !== 'DELETE') throw new AuthError('Type DELETE to confirm.')
  await deleteAccount(u.id)
  json(res, 200, { ok: true }, { 'set-cookie': 'imp_s=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0' })
})

// With sign-up open, anyone still on the waitlist is let in as room allows.
onTick('waitlist', 10 * 60_000, () => drainWaitlist())
