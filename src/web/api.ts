// The workspace's account endpoints: settings, invites, deletion.
import { drainWaitlist, letsInNow, room, signupOpen } from './admit.ts'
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
import { usesHelper } from '../pages/store.ts'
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
  const state = row.kind !== 'user' && row.used >= row.capacity ? 'referral_limit' : (await room()) <= 0 ? 'at_capacity' : 'open'
  // signup: whether someone can get in without this invite (sign-up is open and there is room).
  json(res, 200, { state, from: row.name?.split(' ')[0] ?? null, signup: await letsInNow() })
})

// Who may open a page Impulse made for them (R13.8): only its owner sees or changes this.
route('GET', '/api/pages/:id', async (_req, res, ctx) => {
  const page = await pages.byId(ctx.params.id!)
  if (!page || page.userId !== me(ctx).id) return json(res, 404, { error: 'This page isn’t here.' })
  // A hotel guide closes to everyone but its owner at check-in, whatever is chosen here: the page says when.
  const closes = page.kind === 'guide' && page.publicUntil ? { closesAt: page.publicUntil.toISOString(), closed: Date.now() >= page.publicUntil.getTime() } : {}
  // Whether people fill it in (a checklist, a splitter), so the owner may lock it, and whether it is locked.
  const interactive = page.kind !== 'guide' && usesHelper((await pages.html(page).catch(() => undefined)) ?? '')
  json(res, 200, { title: page.title, public: page.isPublic, link: pageLink(page), interactive, locked: page.dataLocked, ...closes })
})

route('POST', '/api/pages/:id', async (_req, res, ctx) => {
  const u = me(ctx)
  const page = await pages.byId(ctx.params.id!)
  if (!page || page.userId !== u.id) return json(res, 404, { error: 'This page isn’t here.' })
  const b = body<{ public?: unknown; locked?: unknown }>(ctx)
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

/** Links an iCloud email so iMessages sent from it reach the agent (R2.13). */
route('POST', '/api/me/icloud', async (_req, res, ctx) => {
  const u = me(ctx)
  const email = String(body<{ email?: unknown }>(ctx).email ?? '').trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AuthError('Enter the email you use for iMessage.')
  // Nothing here proves the address is theirs, so one already linked to another account stays with it.
  if (!(await identities.claim(u.id, 'imessage', email))) throw new AuthError('That address is already linked to another Impulse account.', 409)
  json(res, 200, { ok: true })
})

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
