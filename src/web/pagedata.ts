// The address a page's own script reads and writes what is entered on it (pages/store.ts says what is kept and
// who may change it). It is on the app's host, outside /api: the page runs in a box with no origin and sends no
// cookie, so it is let in from anywhere (Access-Control-Allow-Origin *) and who is asking is never taken from a
// session. The JSON comes as plain text, which a browser sends without asking first.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { json, readBytes, route, type Ctx } from '../server.ts'
import { allow, apiAllowed, ceilings, clientAddress } from '../safety/limits.ts'
import { openToAll } from '../pages/pages.ts'
import { DATA_LIMITS, ownerTokenOk, pageAndData, readPatch, saveData, SAY } from '../pages/store.ts'
import { pageWrites } from '../metrics.ts'

const MINUTE = 60_000
/** A change's body: the page's whole size and room for the JSON around it. */
const MOST_BODY = DATA_LIMITS.bytes + 8 * 1024

/** The page and what this asker may do with it; nothing when they may not open it (they are told it is not there). */
async function reach(ctx: Ctx, since?: number) {
  const found = await pageAndData(ctx.params.id!, since)
  if (!found || found.page.kind === 'guide') return undefined
  const owner = ownerTokenOk(found.page.id, ctx.url.searchParams.get('t'))
  if (!owner && !openToAll(found.page)) return undefined
  return { ...found, owner, edit: owner || !found.page.dataLocked }
}

const refuse = (res: ServerResponse, status: number, why: keyof typeof SAY, result: string) => {
  pageWrites.inc({ result })
  json(res, status, { error: SAY[why] })
}
const network = (req: IncomingMessage) => clientAddress(req.headers, req.socket.remoteAddress)

route('GET', '/p/:id/data', async (req, res, ctx) => {
  res.setHeader('access-control-allow-origin', '*')
  if (!apiAllowed(`page:${network(req)}`)) return json(res, 429, { error: SAY.slow })
  const v = ctx.url.searchParams.get('v')
  const since = v !== null && /^\d{1,9}$/.test(v) ? Number(v) : undefined
  const r = await reach(ctx, since)
  if (!r) return json(res, 404, { error: SAY.gone })
  // Nothing newer than what the page has: no body at all.
  if (!r.data) return void res.writeHead(204, { 'cache-control': 'no-store' }).end()
  json(res, 200, { v: r.v, data: r.data, edit: r.edit })
})

route('POST', '/p/:id/data', async (req, res, ctx) => {
  res.setHeader('access-control-allow-origin', '*')
  const from = network(req)
  if (!apiAllowed(`page:${from}`)) return (req.resume(), refuse(res, 429, 'slow', 'limited'))
  // Too much is refused before it is read, and anything that says less than it sends stops at the same size.
  if (Number(req.headers['content-length'] ?? 0) > MOST_BODY) return (req.resume(), refuse(res, 413, 'full', 'full'))
  const text = await readBytes(req, MOST_BODY).then((b) => b.toString('utf8'), () => undefined)
  if (text === undefined) return refuse(res, 413, 'full', 'full')
  const change = readPatch(text)
  if ('error' in change) return refuse(res, 400, 'bad', 'bad')
  const r = await reach(ctx)
  if (!r) return refuse(res, 404, 'gone', 'gone')
  if (!r.edit) return refuse(res, 403, 'locked', 'locked')
  if (!(await allow(`pagedata:page:${r.page.id}`, ceilings.pageWritesPerPagePerMinute(), MINUTE)) || !(await allow(`pagedata:net:${from}`, ceilings.pageWritesPerNetworkPerMinute(), MINUTE))) {
    return refuse(res, 429, 'slow', 'limited')
  }
  // A page removed a moment ago has no row to keep it under.
  const saved = await saveData(r.page.id, change).catch((err: { code?: string }) => (err?.code === '23503' ? null : Promise.reject(err)))
  if (saved === null) return refuse(res, 404, 'gone', 'gone')
  if (!saved) return refuse(res, 413, 'full', 'full')
  pageWrites.inc({ result: 'ok' })
  json(res, 200, saved)
})
