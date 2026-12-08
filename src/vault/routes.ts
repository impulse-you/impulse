// The vault's endpoints: the workspace Vault page, and the secure links the
// agent sends (save a login, a card, personal info; confirm a purchase with
// the card's CVV). Also connects the vault to tasks.
import { route, json, type Ctx } from '../server.ts'
import { AuthError } from '../web/auth.ts'
import { ADDED_BY_PERSON, describeVault, dropCvv, holdCvv, vault, VaultError, type Section } from './vault.ts'
import { findLink, useLink } from '../agent/links.ts'
import { setTaskVault } from '../agent/task.ts'
import { applyAnswer } from '../agent/answers.ts'
import { addMainTools } from '../agent/turn.ts'
import { events, jobs, questions, tasks, type User } from '../db/repo.ts'

function me(ctx: Ctx): User {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

function parse(ctx: Ctx): Record<string, any> {
  try {
    return JSON.parse(ctx.raw || '{}')
  } catch {
    throw new AuthError('Bad request.')
  }
}

async function guarded<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f()
  } catch (e) {
    if (e instanceof VaultError) throw new AuthError(e.message)
    throw e
  }
}

route('GET', '/api/vault', async (_req, res, ctx) => {
  json(res, 200, { items: await vault.list(me(ctx).id) })
})

route('POST', '/api/vault', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = parse(ctx)
  const section = String(b.section) as Section
  if (!(ADDED_BY_PERSON as readonly string[]).includes(section)) throw new AuthError('Pick Logins, Cards, Personal info or Health insurance.')
  const item = await guarded(() => vault.add(u.id, section, String(b.label ?? ''), b.fields ?? {}, Array.isArray(b.sites) ? b.sites.map(String) : []))
  json(res, 200, { item })
})

// An item's edit form: everyday details, and only which secrets are kept (vault.forEdit). Never cached.
route('GET', '/api/vault/:id', async (_req, res, ctx) => {
  const item = await vault.forEdit(me(ctx).id, ctx.params.id!)
  if (!item) throw new AuthError('No such vault item.', 404)
  json(res, 200, item)
})

route('PUT', '/api/vault/:id', async (_req, res, ctx) => {
  const u = me(ctx)
  const b = parse(ctx)
  if (!(await vault.get(u.id, ctx.params.id!))) throw new AuthError('No such vault item.', 404)
  const item = await guarded(() => vault.edit(u.id, ctx.params.id!, String(b.label ?? ''), b.fields ?? {}, Array.isArray(b.sites) ? b.sites.map(String) : undefined))
  json(res, 200, { item })
})

route('DELETE', '/api/vault/:id', async (_req, res, ctx) => {
  await vault.remove(me(ctx).id, ctx.params.id!)
  json(res, 200, { ok: true })
})

/** After the person saves something a task was waiting for, the task carries on. */
async function continueAfterSave(userId: string, taskId: string | null, what: string, channel: string | null) {
  const t = taskId ? await tasks.byId(taskId) : undefined
  // Only while it is still waiting: a save sent twice at once resumes the task once.
  if (t && t.userId === userId && t.status === 'waiting_on_user' && (await tasks.resume(t.id, { resume: `The person saved ${what} in the vault. Use it with fill_from_vault.` }))) return
  await events.add(userId, 'vault_saved', { what, channel })
}

route('POST', '/api/links/:token', async (_req, res, ctx) => {
  const u = me(ctx)
  const token = ctx.params.token!
  const l = await findLink(token)
  if (!l || l.usedAt || l.expiresAt < new Date()) throw new AuthError('This link has expired or was already used. Ask Impulse for a new one.', 410)
  if (l.userId !== u.id) throw new AuthError('This link belongs to another account.', 403)
  const b = parse(ctx)
  if (l.purpose === 'purchase_confirm') {
    const meta = l.meta as { cardItemId?: string; taskId?: string }
    if (!meta.cardItemId) throw new AuthError('No card on this purchase.')
    const cvv = String(b.cvv ?? '').trim()
    await guarded(async () => holdCvv(u.id, meta.cardItemId!, cvv))
    // Kept with the card when they ask, so the next payment with it needs only their yes.
    if (b.save === true) await guarded(() => vault.setFields(u.id, meta.cardItemId!, { cvv }))
    if (!(await useLink(token))) throw new AuthError('This link was already used.', 410)
    const taskId = meta.taskId ?? l.taskId
    const qn = taskId ? await questions.pendingPurchase(taskId) : undefined
    if (qn) await applyAnswer(qn.id, true)
    return json(res, 200, { ok: true })
  }
  const section = (ADDED_BY_PERSON as readonly string[]).includes(l.purpose) ? (l.purpose as Section) : undefined
  if (!section) throw new AuthError('This link cannot save anything.')
  const sites = Array.isArray(b.sites) ? b.sites.map(String) : (l.meta as { site?: string }).site ? [String((l.meta as { site?: string }).site)] : []
  const item = await guarded(() => vault.add(u.id, section, String(b.label ?? ''), b.fields ?? {}, sites))
  await useLink(token)
  await continueAfterSave(u.id, l.taskId, `${item.label} (${section}, vault id ${item.id})`, l.channel)
  json(res, 200, { ok: true })
})

// ---- Tasks use the vault without seeing it -----------------------------------

setTaskVault({
  list: describeVault,
  fill: (userId) => (itemId, field, pageUrl) => vault.reveal(userId, itemId, field, pageUrl),
  newLogin: (userId, label, site, username) => vault.newAgentLogin(userId, label, site, username),
  forgetCvv: dropCvv,
  card: (userId, cardId) => vault.cardInfo(userId, cardId),
  cvvCardsEnding: (userId, last4) => vault.cvvCardsEnding(userId, last4),
  saveTotp: (userId, itemId, secret) => vault.setFields(userId, itemId, { totp_secret: secret }),
})

