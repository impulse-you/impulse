// The task agent's hands on the web: the user's own Chrome in their E2B
// browser sandbox (logged in to their accounts), driven over DevTools.
//
// Secrets never reach the model. Vault values are typed into the page by the
// server (fill_from_vault); every page read the model gets has those values
// scrubbed, and screenshots mask the fields they were typed into.
import type { Browser, BrowserContext, Locator, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import type { BrowserLease, Move } from '../computer/e2b.ts'
import type { Tool } from './claude.ts'
import { putObject } from '../storage/r2.ts'
import { randomUUID } from 'node:crypto'

export interface BrowserSession {
  page(): Promise<Page>
  /** Values that must never be shown to the model (filled vault fields). */
  secrets: Set<string>
  /** Fields holding secrets on the current page, masked in screenshots. */
  secretFields: Locator[]
  screenshots: string[]
  close(): Promise<void>
  /** True once the browser has been opened in this run. */
  readonly open: boolean
  /** Moves the browser to a different address, in `country` or else where it is now. */
  freshAddress?(country?: string): Promise<Move>
  /** Where the browser goes online from now, and the person's own country (two letters), when known. */
  where?(): { country?: string; home?: string }
  /** After a page failed to load: checks the browser's address and replaces it if dead. True when replaced. */
  checkAddress?(): Promise<boolean>
  /** True when the browser has no way online at all (see OFFLINE). */
  offline?(): boolean
}

/** A browser session; the lease (a sandbox) is taken on first use and released on close. */
export function openSession(getLease: () => Promise<BrowserLease>): BrowserSession {
  let lease: BrowserLease | undefined
  let browser: Browser | undefined
  let ctx: BrowserContext | undefined
  let current: Page | undefined
  const s: BrowserSession = {
    secrets: new Set(),
    secretFields: [],
    screenshots: [],
    async page() {
      if (current && !current.isClosed() && browser?.isConnected()) return current
      lease ??= await getLease()
      // Chrome went away under us (it crashed, and its start loop brought it back): find it again.
      if (browser && !browser.isConnected()) {
        browser = ctx = current = undefined
        s.secretFields = []
        await lease.refresh()
      }
      browser ??= await chromium.connectOverCDP(lease.cdp.wsEndpoint, { headers: lease.cdp.headers, timeout: 60_000 })
      ctx ??= browser.contexts()[0] ?? (await browser.newContext())
      current = ctx.pages().at(-1) ?? (await ctx.newPage())
      return current
    },
    async close() {
      await browser?.close().catch(() => {})
      browser = undefined
      await lease?.release().catch(() => {})
      lease = undefined
    },
    get open() {
      return !!browser
    },
    async checkAddress() {
      return lease ? lease.checkAddress().catch(() => false) : false
    },
    offline() {
      return lease?.offline?.() ?? false
    },
    where() {
      return { ...(lease?.country ? { country: lease.country } : {}), ...(lease?.home ? { home: lease.home } : {}) }
    },
    async freshAddress(country?: string) {
      lease ??= await getLease()
      const was = current && !current.isClosed() ? current.url() : undefined
      const move = await lease.freshAddress(country)
      if (!move.moved) return move
      // Chrome restarted: drop the old connection and reconnect, back on the same page. Fields that held
      // secrets are gone with the old page.
      await browser?.close().catch(() => {})
      browser = ctx = current = undefined
      s.secretFields = []
      if (was && /^https?:/.test(was)) await (await s.page()).goto(was, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => {})
      return move
    },
  }
  return s
}

export function scrub(text: string, secrets: Set<string>): string {
  let out = text
  for (const v of secrets) if (v.length >= 3) out = out.split(v).join('[hidden]')
  return out
}

/** Finds an element from a description: "role=button name=Book", "text=Sign in", "label=Email", or a CSS selector. */
export function locate(page: Page, target: string): Locator {
  const t = target.trim()
  const role = t.match(/^role=(\w+)(?:\s+name=(.+))?$/i)
  if (role) return page.getByRole(role[1] as Parameters<Page['getByRole']>[0], role[2] ? { name: role[2].replace(/^["']|["']$/g, ''), exact: false } : {}).first()
  if (/^text=/i.test(t)) return page.getByText(t.slice(5).replace(/^["']|["']$/g, ''), { exact: false }).first()
  if (/^label=/i.test(t)) return page.getByLabel(t.slice(6).replace(/^["']|["']$/g, ''), { exact: false }).first()
  if (/^placeholder=/i.test(t)) return page.getByPlaceholder(t.slice(12).replace(/^["']|["']$/g, ''), { exact: false }).first()
  return page.locator(t).first()
}

export async function outline(page: Page, secrets: Set<string>, max = 14000): Promise<string> {
  let tree = ''
  try {
    tree = await page.locator('body').ariaSnapshot({ timeout: 10_000 })
  } catch {
    tree = (await page.locator('body').innerText({ timeout: 10_000 }).catch(() => '')).slice(0, max)
  }
  const head = `URL: ${page.url()}\nTitle: ${await page.title().catch(() => '')}\n\n`
  const body = scrub(tree, secrets)
  return head + (body.length > max ? body.slice(0, max) + '\n… (truncated; use browser_find to look for something specific)' : body)
}

export type VaultFill = (itemId: string, field: string, pageUrl: string) => Promise<string>

/** The browser tools a task agent gets. `fill` resolves a vault field server-side. */
/** Chrome errors that mean the connection failed before the site could answer. */
// Names are looked up through the address too (see CHROME_POLICY), so a lookup that fails is the address failing.
export const NETWORK_ERROR = /net::ERR_(TIMED_OUT|CONNECTION_\w+|TUNNEL_CONNECTION_FAILED|PROXY_\w+|SOCKS_\w+|EMPTY_RESPONSE|NETWORK_CHANGED|SSL_PROTOCOL_ERROR|ADDRESS_UNREACHABLE|NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|DNS_\w+)/

/**
 * What a task is told when its browser has no way online. It names whose fault it is and what not to do: a
 * task once spent twelve minutes reloading and changing addresses, and its report offered two other shopping
 * sites that would have failed the same way.
 */
export const OFFLINE = 'OFFLINE: Impulse\'s browser cannot get online at all right now. The fault is on Impulse\'s side, not the site\'s, and every site will fail the same way. Do not reload, do not ask for a new address and do not try another site. Finish now with success false and say exactly this: your browser is offline on your side, nothing was opened or changed, the people who run Impulse have been told, and they can ask again in a little while. Do not suggest another site or app.'

/**
 * A link the browser may open: http or https only. The browser runs on the person's own sandbox, signed in to
 * their sites, and a page or an email can tell the agent what to open. A file:// link would show it the machine's
 * files (the profile, the cookies saved with it), and chrome:// the browser's own settings.
 */
function webLink(input: unknown): string {
  let u: URL
  try {
    u = new URL(String(input))
  } catch {
    throw new Error('Give a full http or https link.')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Only http or https links can be opened, not ${u.protocol}`)
  return u.href
}

export function browserTools(session: BrowserSession, opts:{ userId: string; fill?: VaultFill; onScreenshot?: (key: string) => void }): Tool[] {
  let moves = 0
  const settle = async (page: Page) => {
    await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {})
    await page.waitForTimeout(600)
  }
  return [
    {
      name: 'browser_open',
      description: 'Open a URL in the user\'s browser (already signed in to the sites they use). Returns the page outline.',
      input_schema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
      async run(i) {
        const url = webLink(i.url)
        session.secretFields = []
        let page = await session.page()
        if (session.offline?.()) throw new Error(OFFLINE)
        const go = () => page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45_000 })
        try {
          await go()
        } catch (err) {
          // The connection itself failed, not the site: the browser's address may have died. Check it (a dead
          // one is replaced) and try once more.
          if (!NETWORK_ERROR.test(String(err))) throw err
          await session.checkAddress?.()
          if (session.offline?.()) throw new Error(OFFLINE)
          try {
            await go()
          } catch (again) {
            // Still no connection through an address that answers the check: a slow or half-working one.
            // Take a fresh address in the same country and try a last time.
            if (!NETWORK_ERROR.test(String(again)) || !session.freshAddress || !(await session.freshAddress()).moved) throw again
            page = await session.page()
            await go()
          }
        }
        await settle(page)
        return outline(page, session.secrets)
      },
    },
    {
      name: 'browser_read',
      description: 'Read the current page: URL, title and an accessibility outline of what is on it (buttons, links, fields, text).',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        return outline(await session.page(), session.secrets)
      },
    },
    {
      name: 'browser_find',
      description: 'Find text on the current page; returns matching lines with a little context.',
      input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        const all = scrub(await page.locator('body').innerText({ timeout: 10_000 }), session.secrets)
        const needle = String(i.text).toLowerCase()
        const lines = all.split('\n')
        const hits = lines.flatMap((l, n) => (l.toLowerCase().includes(needle) ? [lines.slice(Math.max(0, n - 1), n + 2).join(' | ')] : []))
        return hits.length ? hits.slice(0, 20).join('\n') : 'Not found on this page.'
      },
    },
    {
      name: 'browser_click',
      description: 'Click an element. Target as "role=button name=Book now", "text=Sign in", "label=Accept terms", or a CSS selector.',
      input_schema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        await locate(page, String(i.target)).click({ timeout: 15_000 })
        await settle(page)
        return outline(page, session.secrets, 8000)
      },
    },
    {
      name: 'browser_type',
      description: 'Type text into a field (replacing what is there). Never use this for passwords, card numbers or codes from the vault: use fill_from_vault.',
      input_schema: { type: 'object', properties: { target: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['target', 'text'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        const el = locate(page, String(i.target))
        await el.fill(String(i.text), { timeout: 15_000 })
        if (i.submit) {
          await el.press('Enter')
          await settle(page)
        }
        return `Typed into ${i.target}.`
      },
    },
    {
      name: 'fill_from_vault',
      description: 'Type a saved vault value (password, card number, expiry, ZIP, authenticator code, address, a passport, loyalty, known traveller or insurance member number) into a field without you seeing it. field is e.g. "username", "password", "totp", "number", "exp_month", "exp_year", "zip", "name", "address", "passport_number", "known_traveller_number", "member_id", "group_number", or "loyalty:" and the programme ("loyalty:Flying Blue").',
      input_schema: { type: 'object', properties: { target: { type: 'string' }, item_id: { type: 'string' }, field: { type: 'string' } }, required: ['target', 'item_id', 'field'], additionalProperties: false },
      async run(i) {
        if (!opts.fill) throw new Error('The vault is not available in this task.')
        const page = await session.page()
        const value = await opts.fill(String(i.item_id), String(i.field), page.url())
        const el = locate(page, String(i.target))
        await el.fill(value, { timeout: 15_000 })
        if (i.field !== 'username') session.secrets.add(value)
        session.secretFields.push(el)
        return `Filled ${i.field} into ${i.target}.`
      },
    },
    {
      name: 'browser_select',
      description: 'Choose an option in a dropdown (by its visible label).',
      input_schema: { type: 'object', properties: { target: { type: 'string' }, option: { type: 'string' } }, required: ['target', 'option'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        await locate(page, String(i.target)).selectOption({ label: String(i.option) }, { timeout: 15_000 })
        return `Selected ${i.option}.`
      },
    },
    {
      name: 'browser_press',
      description: 'Press a key on the current page, e.g. "Enter", "Escape", "PageDown".',
      input_schema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        await page.keyboard.press(String(i.key))
        await settle(page)
        return `Pressed ${i.key}.`
      },
    },
    {
      name: 'browser_back',
      description: 'Go back to the previous page.',
      input_schema: { type: 'object', properties: {}, additionalProperties: false },
      async run() {
        const page = await session.page()
        await page.goBack({ timeout: 20_000 })
        await settle(page)
        return outline(page, session.secrets, 8000)
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Take a screenshot of the current page, to look at it or to send to the user (seat maps, booking confirmations, options). Returns the image and an id you can pass to send_image.',
      input_schema: { type: 'object', properties: { full_page: { type: 'boolean' } }, additionalProperties: false },
      async run(i) {
        const page = await session.page()
        const png = await page.screenshot({ fullPage: !!i.full_page, mask: session.secretFields, timeout: 20_000 })
        const key = `shots/${opts.userId}/${randomUUID()}.png`
        await putObject(key, png, 'image/png')
        session.screenshots.push(key)
        opts.onScreenshot?.(key)
        return [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } },
          { type: 'text', text: `Screenshot id: ${key}` },
        ]
      },
    },
    ...(session.freshAddress
      ? [
          {
            name: 'browser_new_address',
            description:
              "Choose where the browser goes online from. It starts in the person's home country. A site that serves one country (a delivery or grocery app, a local shop, a bank, a government or transport site) expects visitors from that country and may fail or show the wrong prices otherwise: before using one, pass its country (two-letter code, e.g. IN for Zepto, US for 7-Eleven). Also use it with no country when a site keeps failing in a way that is not the person's doing (a button that spins and then says \"Something went wrong\", pages that time out, \"Too many requests\", \"Access denied\"): that gets a fresh address in the same country. The browser restarts and reopens the current page; sign-ins are kept, but anything typed into a form must be entered again.",
            input_schema: { type: 'object', properties: { country: { type: 'string', description: 'Two-letter country code. Leave out to stay in the current country with a fresh address.' } }, additionalProperties: false },
            async run(i) {
              const asked = typeof i.country === 'string' && i.country.trim() ? i.country.trim().toUpperCase() : undefined
              const at = session.where?.().country
              if (asked && (asked === at || (asked === 'UK' && at === 'GB'))) return `The browser already goes online from ${at}.`
              if (moves >= 4) return 'The browser has moved four times in this task. Tell the person what is failing instead.'
              moves++
              const move = await session.freshAddress!(asked)
              const now = move.country ?? "the person's home country"
              if (!move.moved) return `The browser did not move: ${move.why ?? 'unknown reason'}. It still goes online from ${now}.`
              const page = await session.page()
              return `The browser now goes online from a fresh address in ${now}. ${await outline(page, session.secrets, 6000)}`
            },
          } satisfies Tool,
        ]
      : []),
    {
      name: 'browser_wait',
      description: 'Wait a few seconds for a page to update (max 30).',
      input_schema: { type: 'object', properties: { seconds: { type: 'number' } }, required: ['seconds'], additionalProperties: false },
      async run(i) {
        const page = await session.page()
        await page.waitForTimeout(Math.min(30, Math.max(1, Number(i.seconds))) * 1000)
        return outline(page, session.secrets, 6000)
      },
    },
  ]
}
