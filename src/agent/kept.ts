// A task Impulse begins by itself for a deadline their mail gave (connect/deadlines.ts) is kept, in code, to the
// sites the person saved a sign-in for. The owner's decision of 2026-12-11: with the registrar's sign-in on file
// Impulse should do what the notice asks, through the link in the registrar's own mail if that is how it is done.
//
// A mail is written by anyone, and an assistant that opens what a mail points at is what a false notice hopes for.
// So what such a task may touch is not left to its instructions:
// - it is started only when a sign-in is saved for the sender's own site (signInSites). That is what "it has the
//   credentials" means here. A sign-in saved with no site counts for nothing: it would stand for every site;
// - its tools are then held to those sites (keptOn): an address elsewhere is not opened, and a page that goes
//   elsewhere (a redirect, a click) is left at once.
// A saved sign-in is typed only into its own sites as well (vault/vault.ts), so a look-alike page gets nothing.
//
// What this cannot hold: a link on the right site acts when it is opened, and the site may use it to confirm
// something someone else began (a sign-in, a transfer, a change of password or address). The agent is told never
// to act on those unasked (deadlines.ts), and that part is its judgement.
import { q } from '../db/pool.ts'
import { messages } from '../db/repo.ts'
import { siteMatches } from '../safety/monitor.ts'
import { vault } from '../vault/vault.ts'
import type { BrowserSession } from './browser.ts'
import type { Tool } from './claude.ts'

/** Written by code at the end of such a task's instructions (tools.ts start_task), and read from there by its tools (task.ts). */
export const ONLY_ON = '[This task may only be on these sites:'

/** The sites a task is kept to: from the last such line in its instructions, which is the one code wrote. Undefined for a task that is not kept. */
export function onlyOn(instructions: string | null | undefined): string[] | undefined {
  const all = [...String(instructions ?? '').matchAll(/\[This task may only be on these sites:([^\]\n]*)\]/g)]
  const last = all.at(-1)
  return last ? last[1]!.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : undefined
}

/** The line that keeps a task to `sites`. */
export const onlyOnLine = (sites: string[]) => `${ONLY_ON} ${sites.join(', ')}]`

/** True when `url` is a page on one of `sites` (the site itself or a host under it). Never for an empty list. */
const onSites = (url: string, sites: string[]) => sites.length > 0 && siteMatches(url, sites)

/**
 * The sites of the sign-ins the person saved for the site a mail came from (`host`, the sender's own): every site of
 * each sign-in that `host` is on. Empty when they saved none, which means Impulse does not have the credentials.
 */
export async function signInSites(userId: string, host: string): Promise<string[]> {
  const out = new Set<string>()
  for (const item of await vault.list(userId)) {
    if (item.section !== 'login' || !item.sites.length || !onSites(`https://${host}/`, item.sites)) continue
    for (const s of item.sites) out.add(s)
  }
  return [...out]
}

/**
 * Whether a task being started in this wake is one Impulse begins itself for a deadline their mail gave, and if so
 * the sender's site and the sites it is to be kept to. `fired` are the schedules that went off in the wake. It is
 * theirs, and not held, when it answers a message they wrote after the reminder went off (`replyTo`): that is their
 * word. By the schedule that fired and not by what kind of wake it is, since a wake that also carries a message of
 * theirs about something else is a reply, and nobody asked for this task there either.
 */
export async function heldFor(userId: string, fired: string[] | undefined, replyTo?: string): Promise<{ site: string; sites: string[] } | undefined> {
  if (!fired?.length) return undefined
  const [due] = await q<{ site: string | null; went: Date | null }>(`SELECT payload->>'site' AS site, last_run_at AS went FROM schedules WHERE user_id = $1 AND id = ANY($2::text[]) AND payload->>'from' = 'mail' ORDER BY last_run_at LIMIT 1`, [userId, fired])
  if (!due) return undefined
  const asked = replyTo ? await messages.byProviderId(replyTo) : undefined
  if (asked && asked.userId === userId && asked.direction === 'in' && !asked.groupId && (!due.went || asked.createdAt.getTime() >= due.went.getTime())) return undefined
  const site = due.site ?? ''
  return { site, sites: site ? await signInSites(userId, site) : [] }
}

const addressOf = (input: unknown): string => {
  const s = String(input ?? '').trim()
  return /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`
}

/**
 * `tools` held to `sites`: nothing is opened elsewhere, and after every tool the page is looked at, so a click or a
 * redirect that left the sites is undone and said. Unchanged when the task is not a kept one (`sites` undefined).
 */
export function keptOn(tools: Tool[], session: BrowserSession, sites: string[] | undefined): Tool[] {
  if (!sites) return tools
  const said = sites.length ? `This task may only be on ${sites.join(', ')}, the sites the person saved a sign-in for` : 'This task may not open any page'
  return tools.map((t) => ({
    ...t,
    async run(i: Record<string, unknown>) {
      if (t.name === 'browser_open' && !onSites(addressOf(i.url), sites)) throw new Error(`${said}. That address is somewhere else, so it was not opened. If the job cannot be done without it, stop and ask the person.`)
      const out = await t.run(i)
      if (session.open) {
        const page = await session.page()
        const at = page.url()
        if (/^https?:/i.test(at) && !onSites(at, sites)) {
          const host = (() => { try { return new URL(at).hostname } catch { return 'another site' } })()
          await page.goto('about:blank').catch(() => {})
          throw new Error(`${said}. The page went to ${host}, which this task may not be on, so it was left. If the job cannot be done without it, stop and ask the person.`)
        }
      }
      return out
    },
  }))
}
