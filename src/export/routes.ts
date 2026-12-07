// The export's routes and its job. Downloading takes a fresh code (sendConfirm, verifyConfirm), which gives a
// one-use link for ten minutes. A link rather than the file in answer to the code: an iPhone's Home Screen app and
// Safari do not share cookies, so in the installed app the download opens in the browser, where the link works
// without a sign-in.
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { and, eq } from 'drizzle-orm'
import { route, json, body, notFoundHtml, type Ctx } from '../server.ts'
import { onJob } from '../runnow.ts'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { AuthError, sendConfirm, signInFrom, verifyConfirm } from '../web/auth.ts'
import { createLink, findLink, useLink } from '../agent/links.ts'
import { appLink } from '../agent/outbox.ts'
import { openObject } from '../storage/r2.ts'
import { downloadable, EXPORT_JOB, listExports, requestExport, runExportJob, viewOf } from './flow.ts'

export const LINK_TTL_MS = 10 * 60_000
export const DOWNLOAD_PATH = '/api/exports/download'

function me(ctx: Ctx) {
  if (!ctx.user) throw new AuthError('Please sign in.', 401)
  return ctx.user
}

onJob(EXPORT_JOB, (job, beat) => runExportJob(job.userId, job.payload, beat))

route('GET', '/api/me/exports', async (_req, res, ctx) => {
  json(res, 200, await listExports(me(ctx).id))
})

route('POST', '/api/me/exports', async (_req, res, ctx) => {
  json(res, 200, { export: await requestExport(me(ctx)) })
})

route('POST', '/api/me/exports/:id/code', async (_req, res, ctx) => {
  const u = me(ctx)
  await downloadable(u.id, ctx.params.id!)
  json(res, 200, await sendConfirm(u, 'export'))
})

route('POST', '/api/me/exports/:id/download', async (_req, res, ctx) => {
  const u = me(ctx)
  const r = await downloadable(u.id, ctx.params.id!)
  await verifyConfirm(u, 'export', String(body<{ code?: unknown }>(ctx).code ?? ''))
  const { token } = await createLink(u.id, 'export', { exportId: r.id }, { ttlMs: LINK_TTL_MS })
  json(res, 200, { url: appLink(`${DOWNLOAD_PATH}?t=${encodeURIComponent(token)}`) })
})

const page = (res: Parameters<Parameters<typeof route>[2]>[1], status: number, title: string, text: string) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(notFoundHtml(title, text))
}

// No sign-in needed: the token is the proof, made after the code check, for ten minutes and one use.
route('GET', DOWNLOAD_PATH, async (_req, res, ctx) => {
  const token = ctx.url.searchParams.get('t') ?? ''
  const l = token ? await findLink(token) : undefined
  if (!l || l.purpose !== 'export') return page(res, 404, 'This link isn’t right.', 'Ask for a new download in Settings, under Data and privacy.')
  const spent = () => page(res, 410, 'This link was used or has expired.', 'Each download link works once, for ten minutes. Ask for a new one in Settings, under Data and privacy.')
  if (l.usedAt || l.expiresAt <= new Date()) return spent()
  const exportId = String((l.meta as { exportId?: unknown }).exportId ?? '')
  const [r] = await orm().select().from(t.dataExports).where(and(eq(t.dataExports.id, exportId), eq(t.dataExports.userId, l.userId)))
  const v = r ? viewOf(r) : undefined
  if (!r || !r.r2Key || v?.status !== 'ready') return page(res, 410, 'This export has expired.', 'Ask for a new export in Settings, under Data and privacy.')
  // The file is opened before the link is taken: a storage fault leaves the link for another try, rather than
  // spending it and the person's code (five a day).
  const stored = await openObject(r.r2Key).catch(() => undefined)
  if (!stored?.ok || !stored.body) {
    await stored?.body?.cancel().catch(() => {})
    return page(res, 503, 'Your export can’t be opened right now.', 'Open the same link again in a minute. It still works.')
  }
  // Taken last, and atomically, so the same link opened twice at once downloads once; the loser closes the file.
  if (!(await useLink(token))) {
    await stored.body.cancel().catch(() => {})
    return spent()
  }
  // Kept for the export history, as Instinct shows it: when, on what and from where.
  const from = signInFrom(_req.headers, _req.socket.remoteAddress)
  await orm().update(t.dataExports).set({ downloadedAt: new Date(), downloadAgent: from.agent ?? null, downloadPlace: [from.city, from.region].filter(Boolean).join(', ') || from.country || null }).where(eq(t.dataExports.id, r.id))
  const day = (r.readyAt ?? r.createdAt).toISOString().slice(0, 10)
  res.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="impulse-data-${day}.zip"`,
    'cache-control': 'no-store',
    ...(stored.headers.get('content-length') ? { 'content-length': stored.headers.get('content-length')! } : {}),
  })
  await pipeline(Readable.fromWeb(stored.body as import('node:stream/web').ReadableStream), res)
})
