// Inbox clean-up: archive, label and trash by a Gmail search, and unsubscribe, as people loved it on Instinct
// (one person went from 60,000 emails to 4,000 overnight, with 77 unsubscribes). Nothing changes before the
// person has seen what will happen, with exact counts, and said yes (consent.ts). The yes runs it once, and the
// ids of what was changed are kept on that approval, so "undo that" puts the emails back. Nothing is ever deleted
// for good: trash keeps mail for 30 days.
import type { Tool } from '../agent/claude.ts'
import { questions } from '../db/repo.ts'
import { allow, ceilings, windows } from '../safety/limits.ts'
import { accountsOf, currentAccount } from './oauth.ts'
import { GMAIL, gapi, header, inFlight, labelId, sendGmail } from './google.ts'
import { addresses, askYes, emailOf, hashOf, yesFor, type Email, type Where } from './consent.ts'
import { fetchWith } from '../http.ts'

type Json = Record<string, any>

/** Gmail changes at most 1,000 messages in one call. */
const BATCH = 1000
/** One plan holds at most this many emails, since their ids are kept for its undo. A bigger inbox takes a second round. */
const MOST = 100_000
// Reading one email's headers costs 20 of a person's 6,000 Gmail quota units a minute (a batch change of 1,000
// costs 50), so the emails read for who sent them, and the senders looked up, are bounded.
const SAMPLE = 150
const MOST_SENDERS = 150
const HEADERS = 'format=metadata&metadataHeaders=From&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post'

interface Step { do: 'archive' | 'trash' | 'label'; query: string; what: string; label?: string; ids: string[] }
type Way = { sender: string; name: string; how: 'post'; url: string } | { sender: string; name: string; how: 'mailto'; email: Email; hash: string }
type Skip = { sender: string; name: string; skip: string }
interface Plan { account: string; steps: Step[]; unsubscribe: Way[] }
interface Ran { done: number[]; labelIds: Array<string | null>; unsubscribed: string[]; failed: string[]; stopped?: string }

const count = (n: number) => n.toLocaleString('en-US')
/** "A, B and C" */
const listed = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : (xs[0] ?? ''))
/** A sender's name, as shown to the person: the sender writes it, so a long one gives way to their address. */
function nameOf(from: string): string {
  const name = from.replace(/<[^>]*>/, '').replace(/["\s]+/g, ' ').trim()
  return name && name.length <= 40 ? name : (addresses(from)[0] ?? name.slice(0, 40))
}

/** Every email a search finds, newest first, up to `most`, and Gmail's estimate of how many there are. */
async function idsOf(userId: string, query: string, most: number): Promise<{ ids: string[]; more: boolean; about: number }> {
  const ids: string[] = []
  let page: string | undefined
  let about = 0
  do {
    const d = await gapi(userId, `${GMAIL}/messages?q=${encodeURIComponent(query)}&maxResults=500${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`)
    if (!page) about = Number(d.resultSizeEstimate ?? 0)
    for (const m of (d.messages ?? []) as Json[]) ids.push(String(m.id))
    page = d.nextPageToken
  } while (page && ids.length < most)
  return { ids: ids.slice(0, most), more: !!page || ids.length > most, about }
}

/** What a step searches: archiving counts only what is still in the inbox, labelling only what lacks the label. */
function searchOf(s: Pick<Step, 'do' | 'query' | 'label'>): string {
  if (s.do === 'archive') return `(${s.query}) in:inbox`
  if (s.do === 'label') return `(${s.query}) -label:${s.label!.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-')}`
  return s.query
}

/**
 * A one-click link is used only when it is a public https address on the standard port. It comes from an
 * email, and it is fetched from Impulse's own servers, so an address inside a network is never tried.
 */
export function publicLink(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false
  const h = u.hostname.toLowerCase()
  return h.includes('.') && !h.startsWith('[') && !/^[\d.]+$/.test(h) && !/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(h)
}

/** How to leave a sender's list, from their List-Unsubscribe headers: one-click where offered, else an email. */
export function wayOut(sender: string, name: string, list: string, post: string, account: string): Way | Skip {
  const links = [...list.matchAll(/<([^>]+)>/g)].map((m) => m[1]!.trim())
  const web = links.find((l) => /^https:\/\//i.test(l))
  const oneClick = !!web && /List-Unsubscribe=One-Click/i.test(post)
  if (oneClick && publicLink(web!)) return { sender, name, how: 'post', url: web! }
  const mailto = links.find((l) => /^mailto:/i.test(l))
  // The sender writes this email, and it goes out in the person's name: so to one address only, which the person
  // is shown, and with short words (the subject or body a list asks for), never a letter.
  let to: string[] = []
  try {
    if (mailto) {
      const u = new URL(mailto)
      to = addresses(decodeURIComponent(u.pathname))
      const short = (s: string | null) => (s && s.length <= 200 ? s : 'Unsubscribe')
      const email = emailOf({ via: 'gmail', account, to, subject: short(u.searchParams.get('subject')), body: short(u.searchParams.get('body')) })
      if (to.length === 1) return { sender, name, how: 'mailto', email, hash: hashOf(email) }
    }
  } catch {
    // A link that cannot be read is no way out.
  }
  return { sender, name, skip: oneClick ? 'its one-click link is not a public https address' : to.length > 1 ? 'its unsubscribe email would go to more than one address' : web ? 'it offers only a web page, which is never opened for them' : 'it offers no way to unsubscribe' }
}

const wayName = (list: string, post: string) => {
  const w = wayOut('', '', list, post, '')
  return 'how' in w ? (w.how === 'post' ? 'one-click unsubscribe' : 'unsubscribe by email') : /web page/.test(w.skip) ? 'web page only (never opened)' : 'no unsubscribe'
}

/** RFC 8058: a POST with only the one-click pair, no cookie or token, and no redirect followed. */
async function oneClick(url: string): Promise<string | undefined> {
  const form = new FormData()
  form.set('List-Unsubscribe', 'One-Click')
  try {
    const r = await fetchWith('web', url, { method: 'POST', body: form, redirect: 'manual', timeoutMs: 15_000 })
    await r.body?.cancel().catch(() => {})
    return r.ok ? undefined : `their server answered ${r.status}`
  } catch (err) {
    return String((err as Error)?.message ?? err).slice(0, 100)
  }
}

/** Runs `change` over `ids` in Gmail's batches, telling `done` how far it got. */
async function batched(userId: string, ids: string[], change: Json, done: (n: number) => void) {
  for (let n = 0; n < ids.length; n += BATCH) {
    await gapi(userId, `${GMAIL}/messages/batchModify`, { method: 'POST', json: { ids: ids.slice(n, n + BATCH), ...change } })
    done(Math.min(ids.length, n + BATCH))
  }
}

async function senders(userId: string, query: string, sample: number): Promise<string> {
  const { ids, about } = await idsOf(userId, query, sample)
  const heads = await inFlight(ids, 2, (id) => gapi(userId, `${GMAIL}/messages/${id}?${HEADERS}`).catch(() => undefined))
  const by = new Map<string, { from: string; n: number; way: string }>()
  for (const m of heads) {
    if (!m) continue
    const from = header(m, 'From')
    const address = addresses(from)[0]
    if (!address) continue
    const e = by.get(address) ?? { from, n: 0, way: wayName(header(m, 'List-Unsubscribe'), header(m, 'List-Unsubscribe-Post')) }
    e.n++
    by.set(address, e)
  }
  if (!by.size) return `No emails match "${query}".`
  const rows = [...by.values()].sort((a, b) => b.n - a.n).slice(0, 60)
  return [`The newest ${heads.length} of about ${count(about)} emails matching "${query}", by sender (sender, how many of those, how to unsubscribe):`, ...rows.map((r) => `${r.from}: ${r.n}, ${r.way}`)].join('\n')
}

async function plan(userId: string, account: string, i: Json, at: Where): Promise<string> {
  const steps: Step[] = []
  let room = MOST
  let capped = false
  for (const s of (Array.isArray(i.steps) ? i.steps : []).slice(0, 10) as Json[]) {
    const step = { do: s.do, query: String(s.query ?? '').trim(), what: String(s.what ?? '').trim(), ...(s.label ? { label: String(s.label).trim() } : {}) } as Step
    if (!['archive', 'trash', 'label'].includes(step.do) || !step.query || !step.what || (step.do === 'label' && !step.label)) return `Not shown: each step needs do (archive, trash or label), query, what, and for label the label's name.`
    const found = await idsOf(userId, searchOf(step), room)
    room -= found.ids.length
    capped ||= found.more
    steps.push({ ...step, ids: found.ids })
  }
  const asked = [...new Set((Array.isArray(i.unsubscribe) ? i.unsubscribe : []).flatMap((s: unknown) => addresses(s)))].slice(0, MOST_SENDERS)
  const ways = await inFlight(asked, 2, async (sender): Promise<Way | Skip> => {
    try {
      const hit = (await gapi(userId, `${GMAIL}/messages?q=${encodeURIComponent(`from:${sender}`)}&maxResults=1`)).messages?.[0]?.id
      if (!hit) return { sender, name: sender, skip: 'no email from them was found' }
      const m = await gapi(userId, `${GMAIL}/messages/${hit}?${HEADERS}`)
      return wayOut(sender, nameOf(header(m, 'From')), header(m, 'List-Unsubscribe'), header(m, 'List-Unsubscribe-Post'), account)
    } catch {
      return { sender, name: sender, skip: 'their email could not be read' }
    }
  })
  const out = ways.filter((w): w is Way => 'how' in w)
  const skipped = ways.filter((w): w is Skip => 'skip' in w)
  const doing = steps.filter((s) => s.ids.length)
  const notIncluded = skipped.length ? ` Not included: ${skipped.map((s) => `${s.sender} (${s.skip})`).join('; ')}.` : ''
  if (!doing.length && !out.length) return `Nothing to ask: no email matches those searches and no sender can be unsubscribed from.${notIncluded}`

  const lines = doing.map((s) => (s.do === 'archive' ? `Archive ${count(s.ids.length)} ${s.what}` : s.do === 'trash' ? `Move ${count(s.ids.length)} ${s.what} to the trash` : `Label ${count(s.ids.length)} ${s.what} as "${s.label}"`))
  if (out.length) {
    const named = out.slice(0, 3).map((w) => w.name)
    const such = out.length > named.length ? `${named.join(', ')} and ${count(out.length - named.length)} more` : listed(named)
    // An unsubscribe email goes out in their name, so they see each one: where it goes and what it says.
    const mails = out.flatMap((w) => (w.how === 'mailto' ? [`${w.email.to[0]} ("${w.email.subject}")`] : []))
    const emails = mails.length ? ` ${out.length === 1 ? 'That means' : `For ${count(mails.length)} of them that means`} an unsubscribe email from your address, to ${listed(mails)}.` : ''
    lines.push(out.length === 1 ? `Unsubscribe from ${such}.${emails}` : `Unsubscribe from ${count(out.length)} senders, such as ${such}.${emails}`)
  }
  const reassure = doing.length ? `Nothing is deleted for good, and I can put the emails back.${doing.some((s) => s.do === 'trash') ? ' Trash keeps them for 30 days.' : ''} ` : ''
  const text = [`Here is the clean-up I would do in ${account || 'your Gmail'}.`, ...lines, '', `${reassure}Reply 👍 to go ahead.`].join('\n')
  const summary = `the inbox clean-up (${[...doing.map((s) => `${s.do} ${count(s.ids.length)}`), ...(out.length ? [`unsubscribe from ${count(out.length)} senders`] : [])].join(', ')})`
  const r = await askYes(userId, { text, kind: 'mail_cleanup', summary, meta: { account, steps: doing, unsubscribe: out } satisfies Plan }, at)
  if ('blocked' in r) return `Not shown to them (${r.blocked}), so nothing can be done.`
  const more = capped ? ` Only the newest ${count(MOST)} matching emails are in this plan: once it has run, plan another for the rest.` : ''
  return `Shown to them for a yes (approval ${r.id}). Nothing has changed yet.${at.taskId ? ' Stop now: you are resumed with their answer.' : ` Once they say yes, run it with gmail_cleanup action run and approval_id ${r.id}. End your turn now.`}${notIncluded}${more}`
}

async function run(userId: string, id: string): Promise<string> {
  const y = await yesFor(userId, id, 'mail_cleanup', 'this clean-up')
  if ('refused' in y) return `Not run: ${y.refused}.`
  if (!(await allow(`mail:cleanup:${userId}`, ceilings.mailCleanupsPerPersonPerDay(), windows.DAY))) return `Not run: today's limit of ${ceilings.mailCleanupsPerPersonPerDay()} clean-ups is used up. It resets tomorrow, and their yes still stands.`
  if (!(await questions.useApproval(y.id))) return 'Not run: that yes was already used, once. Doing it again needs a new yes.'
  const p = y.meta as Plan
  const ran: Ran = { done: p.steps.map(() => 0), labelIds: p.steps.map(() => null), unsubscribed: [], failed: [] }
  try {
    await currentAccount.run(p.account || undefined, async () => {
      try {
        for (const [k, s] of p.steps.entries()) {
          if (s.do === 'label') ran.labelIds[k] = await labelId(userId, s.label!)
          // Trash is a label in Gmail: added in batches, it moves mail to the trash, from where it can come back.
          const change = s.do === 'archive' ? { removeLabelIds: ['INBOX'] } : s.do === 'trash' ? { addLabelIds: ['TRASH'] } : { addLabelIds: [ran.labelIds[k]] }
          await batched(userId, s.ids, change, (n) => { ran.done[k] = n })
        }
      } catch (err) {
        // The yes is used: the unsubscribes it covered still go, even when a change to the mail stopped.
        ran.stopped = String((err as Error)?.message ?? err).slice(0, 200)
      }
      await inFlight(p.unsubscribe, 4, async (w) => {
        if (!(await allow(`mail:unsub:${userId}`, ceilings.unsubscribesPerPersonPerDay(), windows.DAY))) return void ran.failed.push(`${w.name} (today's limit on unsubscribes)`)
        // The email is sent only as it was approved, as any email in their name is.
        const why = w.how === 'post' ? await oneClick(w.url) : hashOf(emailOf(w.email)) !== w.hash ? 'the email was changed' : await sendGmail(userId, w.email).then(() => undefined, (e: unknown) => String((e as Error)?.message ?? e).slice(0, 100))
        if (why) ran.failed.push(`${w.name} (${why})`)
        else ran.unsubscribed.push(w.name)
      })
    })
  } catch (err) {
    ran.stopped = String((err as Error)?.message ?? err).slice(0, 200)
  } finally {
    await questions.merge(y.id, { ran })
  }
  const did = p.steps.map((s, k) => (s.do === 'archive' ? `archived ${count(ran.done[k]!)}` : s.do === 'trash' ? `moved ${count(ran.done[k]!)} to the trash` : `labelled ${count(ran.done[k]!)} as "${s.label}"`)).join(', ')
  return [
    `Done in ${p.account || 'their Gmail'}.`,
    did ? `${did[0]!.toUpperCase()}${did.slice(1)}.` : '',
    ran.unsubscribed.length ? `Unsubscribed from ${count(ran.unsubscribed.length)} (${ran.unsubscribed.join(', ')}).` : '',
    ran.failed.length ? `Could not unsubscribe from ${ran.failed.join(', ')}.` : '',
    ran.stopped ? `It stopped early (${ran.stopped}); the counts above are what was done.` : '',
    `To put the emails back: gmail_cleanup action undo approval_id ${y.id}.`,
  ].filter(Boolean).join(' ')
}

async function undo(userId: string, id?: string): Promise<string> {
  const q = id ? await questions.byId(id) : await questions.lastRan(userId, 'mail_cleanup')
  const p = q?.meta as (Plan & { ran?: Ran }) | undefined
  if (!q || q.userId !== userId || q.kind !== 'mail_cleanup' || !p?.ran) return 'Nothing to undo: no clean-up of theirs has run.'
  if (!(await questions.useApproval(q.id, 'undone'))) return 'Nothing to undo: that clean-up was already undone.'
  const back = p.steps.map(() => 0)
  let stopped = ''
  try {
    await currentAccount.run(p.account || undefined, async () => {
      for (const [k, s] of p.steps.entries()) {
        const label = p.ran!.labelIds[k]
        const change = s.do === 'archive' ? { addLabelIds: ['INBOX'] } : s.do === 'trash' ? { removeLabelIds: ['TRASH'] } : label ? { removeLabelIds: [label] } : undefined
        if (change) await batched(userId, s.ids.slice(0, p.ran!.done[k] ?? 0), change, (n) => { back[k] = n })
      }
    })
  } catch (err) {
    stopped = String((err as Error)?.message ?? err).slice(0, 200)
    // What was put back stays back; the rest can be tried again.
    await questions.merge(q.id, { undone: false })
  }
  const did = p.steps.map((s, k) => (s.do === 'archive' ? `${count(back[k]!)} back in the inbox` : s.do === 'trash' ? `${count(back[k]!)} out of the trash` : `"${s.label}" taken off ${count(back[k]!)}`)).join(', ')
  return [
    `Put back in ${p.account || 'their Gmail'}: ${did}.`,
    stopped ? `It stopped early (${stopped}). Mail trashed more than 30 days ago is gone. Try the undo again for the rest.` : '',
    p.ran.unsubscribed.length ? `Unsubscribes stay (${p.ran.unsubscribed.join(', ')}): they can resubscribe on each sender's site.` : '',
  ].filter(Boolean).join(' ')
}

export function cleanupTool(userId: string, at: Where): Tool {
  return {
    name: 'gmail_cleanup',
    description: 'Clean up the person\'s Gmail in bulk. senders: who fills a search (e.g. "category:promotions older_than:1m") and how each lets you unsubscribe. plan: steps (archive, trash or label by a Gmail search, with what, the words for those emails as the person would say them: "newsletters older than a month") and senders to unsubscribe from (their addresses). It counts every email each step would change, shows them the totals and asks for 👍. Nothing changes until they say yes. run: does an approved plan, once, with its approval id. undo: puts the emails back (the latest clean-up, or the one named). Unsubscribes cannot be undone.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['senders', 'plan', 'run', 'undo'] },
        account: { type: 'string', description: 'Which connected Google account (its email). Leave out for the main one.' },
        query: { type: 'string', description: 'For senders: the Gmail search to look in.' },
        steps: {
          type: 'array',
          items: { type: 'object', properties: { do: { type: 'string', enum: ['archive', 'trash', 'label'] }, query: { type: 'string' }, what: { type: 'string' }, label: { type: 'string' } }, required: ['do', 'query', 'what'], additionalProperties: false },
        },
        unsubscribe: { type: 'array', items: { type: 'string' }, description: 'Sender addresses to unsubscribe from.' },
        approval_id: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async run(i) {
      if (i.action === 'run') return run(userId, String(i.approval_id ?? ''))
      if (i.action === 'undo') return undo(userId, i.approval_id ? String(i.approval_id) : undefined)
      // The mailbox is part of what they say yes to: "the main one" is named, in case that changes.
      const accounts = await accountsOf(userId, 'google')
      const named = String(i.account ?? '').trim().toLowerCase()
      if (named && !accounts.includes(named)) return `${named} is not one of their connected Google accounts (${accounts.join(', ')}).`
      const account = named || accounts[0] || ''
      return currentAccount.run(account || undefined, () => (i.action === 'senders' ? senders(userId, String(i.query ?? 'in:inbox'), SAMPLE) : plan(userId, account, i, at)))
    },
  }
}
