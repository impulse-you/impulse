// A page as a PDF file (R13.5), to send in chat as a document. It is printed
// by Chrome on the person's private computer, from the same HTML the link
// opens, so the file looks like the page.
import { readFile } from 'node:fs/promises'
import type { User } from '../db/repo.ts'
import { appLink } from '../agent/outbox.ts'
import { e2b } from '../computer/machines.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { pages, render, type PageRow } from './pages.ts'
import { readData } from './store.ts'
import type { Guide } from './guide.ts'
import { mediaUrl } from '../storage/media.ts'

/**
 * The fonts and the logotype, put inside the file that is printed: a PDF whose lettering depends on a download
 * finishing in time comes out in the wrong typeface when it does not.
 */
const INSIDE: Array<[string, string]> = [['/fonts/geist.woff2', 'font/woff2'], ['/fonts/newsreader.woff2', 'font/woff2'], ['/brand/impulse-logotype-ink.svg', 'image/svg+xml']]
async function selfContained(html: string): Promise<string> {
  for (const [path, type] of INSIDE) {
    // The built workspace in production; the source folder when it has not been built.
    const data = await readFile(new URL(`../../web/dist${path}`, import.meta.url)).catch(() => readFile(new URL(`../../web/public${path}`, import.meta.url))).catch(() => undefined)
    if (data) html = html.replaceAll(appLink(path), `data:${type};base64,${data.toString('base64')}`)
  }
  return html
}

type Run = { stdout?: string; stderr?: string; exitCode?: number }

/** A file name people can read, from the page's title: "Weekly meal plan.pdf". Plain letters only, since it travels in a header. */
export function pdfName(title: string): string {
  const plain = title.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/[^\w .-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
  return `${plain || 'Page'}.pdf`
}

/** Prints a page to PDF and stores it with the person's files. Returns the stored file's id and name. */
export async function pagePdf(user: User, page: PageRow): Promise<{ id: string; name: string }> {
  const stored = await pages.html(page)
  if (!stored) throw new Error('The page is gone.')
  // The pictures go into the file itself, so printing never waits on a download: the one at the top, or a
  // guide's photos.
  const inline = (o: { data: Uint8Array; contentType: string }) => `data:${o.contentType.startsWith('image/') ? o.contentType : 'image/jpeg'};base64,${Buffer.from(o.data).toString('base64')}`
  const picture = page.imageKey && page.kind !== 'guide' ? await getObject(page.imageKey) : undefined
  const inside = new Map<string, string>()
  // A guide whose map cannot be made is printed without one, never with a link to fetch while printing.
  let map: string | null = null
  if (page.kind === 'guide') {
    const g = JSON.parse(stored) as Guide
    for (const key of g.options.flatMap((o) => (o.photo ? [o.photo] : []))) {
      const o = await getObject(key).catch(() => undefined)
      if (o) inside.set(key, inline(o))
    }
    // Made now if nobody has opened the guide yet: the file is someone looking at it.
    const drawn = await pages.guideMap(page, g).catch(() => undefined)
    if (drawn) map = inline({ data: drawn, contentType: 'image/jpeg' })
  }
  // What was entered on it is printed as it is now. The file changes nothing, and the computer printing it holds
  // no stream open.
  const entered = page.kind === 'guide' ? undefined : { entered: await readData(page.id), canEdit: false, live: false }
  const html = await selfContained(render(page, stored, { timeZone: user.timeZone, ...(entered ? { entered } : {}), ...(picture ? { picture: inline(picture) } : {}), pictures: (k) => inside.get(k) ?? mediaUrl(k), map }))
  const sbx = await e2b().ensure(user.id, 'computer')
  const dir = `/home/user/.impulse/pdf/${page.id}`
  await e2b().run(sbx, `rm -rf ${dir} && mkdir -p ${dir}`)
  await sbx.files.write(`${dir}/page.html`, html)
  // Its own throwaway profile, so it never touches a browser the person's tasks are using.
  const print = `cd ${dir} && google-chrome-stable --headless=new --no-sandbox --disable-gpu --user-data-dir=${dir}/profile --no-pdf-header-footer --virtual-time-budget=8000 --print-to-pdf=${dir}/page.pdf file://${dir}/page.html`
  // Out of time or out of reach, the reason is shown as Chrome's own would be, and the folder is still cleared.
  const r: Run = await e2b().run(sbx, print, { timeoutMs: 90_000 }).catch((err: Error) => ({ stderr: err.message, exitCode: 1 }))
  const data = await sbx.files.read(`${dir}/page.pdf`, { format: 'bytes' }).catch(() => undefined)
  await e2b().run(sbx, `rm -rf ${dir}`).catch(() => {})
  if (!data || String.fromCharCode(...data.subarray(0, 4)) !== '%PDF') throw new Error(`The PDF could not be made (${String(r?.stderr ?? '').replace(/\s+/g, ' ').slice(-160) || 'no file came out'}).`)
  const name = pdfName(page.title)
  const key = `files/${user.id}/pages/${page.id}-v${page.version}.pdf`
  await putObject(key, data, 'application/pdf', { name })
  return { id: key, name }
}
