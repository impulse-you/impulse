// Generated pages (R13): itineraries, comparisons, guides, dashboards. The
// HTML lives in R2; the row says who owns it and whether it is public. A page
// is edited in place: same link, new version.
import { randomBytes } from 'node:crypto'
import { one, q } from '../db/pool.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { appLink } from '../agent/outbox.ts'

export interface PageRow {
  id: string
  userId: string
  title: string
  isPublic: boolean
  r2Key: string
  version: number
}

const COLS = `id, user_id as "userId", title, is_public as "isPublic", r2_key as "r2Key", version`

/** Wraps the agent's HTML body in Impulse's page shell (fonts, colours, viewport). */
export function shell(title: string, body: string): string {
  const esc = title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!)
  if (/<html[\s>]/i.test(body)) return body
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc}</title><meta name="robots" content="noindex">
<style>
:root{--ink:#16171a;--soft:#55575d;--paper:#fbfbfa;--mist:#f2f2f0;--line:#e6e6e4}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 64px}h1{font:600 28px/1.2 Georgia,"Times New Roman",serif;margin:0 0 6px}
h2{font:600 20px/1.3 Georgia,serif;margin:28px 0 10px}a{color:var(--ink)}table{border-collapse:collapse;width:100%;margin:12px 0}
th,td{border-bottom:1px solid var(--line);padding:10px 8px;text-align:left;vertical-align:top}th{font-weight:600;background:var(--mist)}
.card{border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0;background:#fff}.muted{color:var(--soft)}
footer{margin-top:48px;color:var(--soft);font-size:13px}img{max-width:100%;border-radius:10px}
</style></head><body><main>${body}<footer>Made by Impulse</footer></main></body></html>`
}

export const pages = {
  async create(userId: string, title: string, html: string, isPublic = false): Promise<{ id: string; url: string }> {
    const id = randomBytes(6).toString('base64url')
    const r2Key = `pages/${id}.html`
    await putObject(r2Key, shell(title, html), 'text/html; charset=utf-8')
    await q(`INSERT INTO pages (id, user_id, title, is_public, r2_key) VALUES ($1,$2,$3,$4,$5)`, [id, userId, title, isPublic, r2Key])
    return { id, url: appLink(`/p/${id}`) }
  },
  async update(userId: string, id: string, f: { title?: string; html?: string; isPublic?: boolean }): Promise<{ url: string }> {
    const page = await one<PageRow>(`SELECT ${COLS} FROM pages WHERE id = $1 AND user_id = $2`, [id, userId])
    if (!page) throw new Error(`no page ${id}`)
    if (f.html !== undefined) await putObject(page.r2Key, shell(f.title ?? page.title, f.html), 'text/html; charset=utf-8')
    await q(`UPDATE pages SET title = coalesce($3, title), is_public = coalesce($4, is_public), version = version + $5, updated_at = now() WHERE id = $1 AND user_id = $2`, [
      id, userId, f.title ?? null, f.isPublic ?? null, f.html !== undefined ? 1 : 0,
    ])
    return { url: appLink(`/p/${id}`) }
  },
  byId: (id: string) => one<PageRow>(`SELECT ${COLS} FROM pages WHERE id = $1`, [id]),
  list: (userId: string) => q<PageRow>(`SELECT ${COLS} FROM pages WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 30`, [userId]),
  async html(page: PageRow): Promise<string | undefined> {
    const o = await getObject(page.r2Key)
    return o ? new TextDecoder().decode(o.data) : undefined
  },
}
