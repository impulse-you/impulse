// What /settings/export shows about the person's data exports, in words. Plain functions, so a test can check
// the words without a browser.

export interface ExportView {
  id: string
  status: 'preparing' | 'ready' | 'failed' | 'expired'
  createdAt: string
  readyAt: string | null
  expiresAt: string | null
  size: number | null
  downloadedAt: string | null
  downloadedOn: string | null
  downloadedFrom: string | null
}

export interface Exports {
  current: ExportView | null
  history: ExportView[]
}

/** The page's state: nothing asked for yet (or the last one expired), being prepared, ready, or failed. */
export type PageState = 'none' | 'preparing' | 'ready' | 'failed'

export const pageState = (e: Exports | undefined): PageState => {
  const s = e?.current?.status
  return s === 'preparing' || s === 'ready' || s === 'failed' ? s : 'none'
}

const when = (iso: string, timeZone?: string) =>
  new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(new Date(iso))
const day = (iso: string, timeZone?: string) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(new Date(iso))

/** "Expires Dec 13, 2026, 4:21 PM". */
export const expiresLine = (e: ExportView, timeZone?: string) => (e.expiresAt ? `Expires ${when(e.expiresAt, timeZone)}` : '')

/** A size as a person reads it ("4.2 MB"). */
export function sizeWords(n: number | null): string {
  if (n === null || n === undefined) return ''
  if (n < 1024) return `${n} bytes`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 10 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

const STATUS_WORDS: Record<ExportView['status'], string> = { preparing: 'Preparing', ready: 'Ready', failed: 'Failed', expired: 'Expired' }

/** One line of the history: when it was asked for, and then its state, expiry and size. */
export function historyLine(e: ExportView, timeZone?: string): { title: string; detail: string; downloaded?: string } {
  const parts = [STATUS_WORDS[e.status]]
  if (e.status === 'ready' && e.expiresAt) parts.push(`expires ${day(e.expiresAt, timeZone)}`)
  if (e.status === 'expired' && e.expiresAt) parts.push(`expired ${day(e.expiresAt, timeZone)}`)
  if (e.size && (e.status === 'ready' || e.status === 'expired')) parts.push(sizeWords(e.size))
  // As Instinct's history does, a downloaded one says when, on what and from where.
  const downloaded = e.downloadedAt ? ['Downloaded ' + when(e.downloadedAt, timeZone), e.downloadedOn, e.downloadedFrom].filter(Boolean).join(' · ') : undefined
  return { title: when(e.createdAt, timeZone), detail: parts.join(' · '), ...(downloaded ? { downloaded } : {}) }
}

/**
 * Whether the download must open outside the app: Impulse installed on a phone's Home Screen keeps its own
 * cookies apart from the browser's (an iPhone always does), and a file it downloads may have nowhere to go.
 */
export const opensOutside = (o: { installed: boolean; phone: boolean }) => o.installed && o.phone
