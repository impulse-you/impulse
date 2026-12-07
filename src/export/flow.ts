// The export's flow, as Instinct's goes: the person asks for it on /settings/export, it is built in a job, they
// are told on their own app when it is ready, and they download it for 7 days after a fresh code check.
import { and, desc, eq } from 'drizzle-orm'
import { orm, tx } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { users, type User } from '../db/repo.ts'
import { queueOrRun } from '../runnow.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { appLink, sendToUser } from '../agent/outbox.ts'
import { AuthError } from '../web/auth.ts'
import { buildExport, EXPORT_DAYS } from './build.ts'

export const EXPORT_JOB = 'export'
export const EXPORT_PAGE = '/settings/export'
/** A build still "preparing" after this is shown as failed: its job is gone (a run in place that died). */
export const STALE_MS = 2 * 3600_000

export interface ExportView {
  id: string
  status: 'preparing' | 'ready' | 'failed' | 'expired'
  createdAt: Date
  readyAt: Date | null
  expiresAt: Date | null
  size: number | null
  /** When it was last downloaded, on what ("Safari on iPhone") and from where ("Ahmedabad, GJ"), as Instinct shows. */
  downloadedAt: Date | null
  downloadedOn: string | null
  downloadedFrom: string | null
}

type Row = typeof t.dataExports.$inferSelect

/** A browser and its device in words ("Safari on iPhone"), from its user agent; null for what it cannot tell. */
export function deviceWords(agent: string | null | undefined): string | null {
  const a = agent ?? ''
  const device = /iPhone/.test(a) ? 'iPhone' : /iPad/.test(a) ? 'iPad' : /Android/.test(a) ? 'Android' : /Macintosh|Mac OS X/.test(a) ? 'Mac' : /Windows/.test(a) ? 'Windows' : /Linux|X11/.test(a) ? 'Linux' : undefined
  // Order matters: Chrome and Edge also say Safari, and Samsung Internet also says Chrome.
  const browser = /SamsungBrowser/.test(a) ? 'Samsung Internet' : /Edg(?:e|A|iOS)?\//.test(a) ? 'Edge' : /Firefox\/|FxiOS/.test(a) ? 'Firefox' : /CriOS|Chrome\//.test(a) ? 'Chrome' : /Safari\//.test(a) ? 'Safari' : undefined
  return device && browser ? `${browser} on ${device}` : null
}

export function viewOf(r: Row, now = new Date()): ExportView {
  let status = r.status as ExportView['status']
  if (status === 'preparing' && now.getTime() - r.createdAt.getTime() > STALE_MS) status = 'failed'
  if (status === 'ready' && r.expiresAt && r.expiresAt <= now) status = 'expired'
  return { id: r.id, status, createdAt: r.createdAt, readyAt: r.readyAt, expiresAt: r.expiresAt, size: r.size, downloadedAt: r.downloadedAt, downloadedOn: deviceWords(r.downloadAgent), downloadedFrom: r.downloadPlace }
}

/** The person's exports, newest first (exports_user_created). */
export async function listExports(userId: string, now = new Date()): Promise<{ current: ExportView | null; history: ExportView[] }> {
  const rows = await orm().select().from(t.dataExports).where(eq(t.dataExports.userId, userId)).orderBy(desc(t.dataExports.createdAt)).limit(20)
  const history = rows.map((r) => viewOf(r, now))
  return { current: history[0] ?? null, history }
}

/**
 * Asks for a new export. One still being prepared is answered as it is, so tapping twice makes one export. The
 * row and its job are written together: a copy that runs exports in place builds it once that has committed.
 */
export async function requestExport(u: User, now = new Date()): Promise<ExportView> {
  const [last] = await orm().select().from(t.dataExports).where(eq(t.dataExports.userId, u.id)).orderBy(desc(t.dataExports.createdAt)).limit(1)
  if (last && viewOf(last, now).status === 'preparing') return viewOf(last, now)
  const max = ceilings.exportsPerPersonPerDay()
  if (!(await allow(`export:${u.id}`, max, windows.DAY))) throw new AuthError(`You can ask for your data ${max} times a day. Try again tomorrow.`, 429)
  const row = await tx(async (c) => {
    const { rows } = await c.query<{ id: string; created_at: Date }>(`INSERT INTO exports (id, user_id, status) VALUES (gen_random_uuid()::text, $1, 'preparing') RETURNING id, created_at`, [u.id])
    await queueOrRun(EXPORT_JOB, u.id, { exportId: rows[0]!.id }, { c, id: `export:${rows[0]!.id}` })
    return rows[0]!
  })
  return { id: row.id, status: 'preparing', createdAt: row.created_at, readyAt: null, expiresAt: null, size: null, downloadedAt: null, downloadedOn: null, downloadedFrom: null }
}

/** The words the person is sent when their export is ready. One place, so the test reads the same. */
export const readyText = () => `Your Impulse data export is ready. You can download it for ${EXPORT_DAYS} days from ${appLink(EXPORT_PAGE)}`

/**
 * The export job: builds the export and, the first time it is ready, tells the person on their own app. A job
 * run again (a retry, a copy that stopped half way) rebuilds it and sends nothing more. A failure is on the row
 * (build.ts) and is not retried: the page says it failed and offers to try again.
 */
export async function runExportJob(userId: string | null, payload: Record<string, unknown>, beat?: () => Promise<void>): Promise<void> {
  const exportId = typeof payload.exportId === 'string' ? payload.exportId : undefined
  if (!userId || !exportId) return
  let first: boolean
  try {
    first = (await buildExport(userId, exportId, new Date(), beat ? { beat } : {})).first
  } catch (err) {
    console.error('[export] failed', exportId, String(err).slice(0, 300))
    return
  }
  if (!first) return
  const u = await users.byId(userId)
  if (!u || u.status === 'deleted') return
  await sendToUser(u, { kind: 'text', text: readyText() }, { origin: 'task' }).catch((err) => console.warn('[export] ready message not sent', String(err).slice(0, 160)))
}

/** The person's export that can be downloaded now, or an error saying why not. */
export async function downloadable(userId: string, exportId: string, now = new Date()): Promise<Row> {
  const [r] = await orm().select().from(t.dataExports).where(and(eq(t.dataExports.id, exportId), eq(t.dataExports.userId, userId)))
  if (!r) throw new AuthError('That export isn’t here.', 404)
  const v = viewOf(r, now)
  if (v.status === 'expired') throw new AuthError('That export has expired. Ask for a new one.', 410)
  if (v.status !== 'ready' || !r.r2Key) throw new AuthError('That export isn’t ready yet.', 409)
  return r
}
