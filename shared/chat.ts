// The conversation as every client draws it and as the server sends it: the shapes of GET /api/chat (src/web/chat.ts
// fills them) and the pure rules of the screen (days, runs, links, lists). One copy, read by the server, the web
// client (web/src/lib/chat.ts) and the Android app (mobile/), so a field added here reaches all three. Free of
// React, of the DOM and of any alias, so node tests and each bundler can load it as it is.

export interface ChatFile {
  url: string
  mime: string
  name?: string
  size?: number
  /** A picture's or video's size in pixels and a tiny blurred preview, so its bubble has its shape at once. */
  w?: number
  h?: number
  thumb?: string
  /** Sent through Document: shown as a file, even when it is a picture. */
  doc?: boolean
  /** A voice note's shape (up to 64 bars, 0 to 100) and length in seconds, when it was recorded in the app. */
  waveform?: number[]
  seconds?: number
  /** A video's first frame, as a picture. */
  poster?: string
}
/** The card under a link (src/web/preview.ts), as kept on its message and, its pictures signed, as the screen draws it. */
export interface Preview {
  url: string
  title: string
  site: string
  image?: string
  description?: string
  /** The site's icon, from our storage. */
  icon?: string
}
/**
 * A card in the chat (the Android app, issue #348): a message that says only what kind of card it is. The app draws
 * its title, its line and its button from what is true at the moment (are contacts connected, are notifications
 * on), so a card never shows a state that has passed. Anywhere a card cannot be drawn, the message's own words
 * stand for it.
 */
export type ChatCard =
  | { kind: 'contacts' }
  | { kind: 'notifications' }
  | { kind: 'connect'; provider: string; name: string }
  | { kind: 'file'; page: string; title: string; link: string }
  /** A pick among a few options (agent/choice.ts): drawn from the question as it stands, answered once. */
  | { kind: 'choice'; question: string }
  /** A task Impulse suggests (shared/task.ts), with Start and Hide, drawn from the task as it stands. */
  | { kind: 'task'; task: string }

/** One thing in the conversation, as the screen draws it. The server picks fields one by one: `meta` is never sent whole. */
/** A thread of the person's own chat with Impulse (issue #374), as the chat shows it. */
export interface ChatTopic {
  id: string
  name?: string
  count: number
}

/**
 * What the line under a run of a thread's messages says, and the chip over the field in the thread: its name, or how
 * many messages it has. Nothing for a thread of one message (its first reply was never stored).
 */
export function topicLabel(t: ChatTopic): string | undefined {
  if (t.count < 2) return undefined
  return t.name ?? `${t.count} messages`
}

/** The words of threads, the same on the web and in the app. */
export const TOPIC_WORDS = {
  reply: 'Reply in thread',
  conversations: 'Conversations',
  noneMore: 'Impulse names your threads as they grow and keeps them here.',
  close: 'Close thread',
} as const

export interface ChatItem {
  /** The message's own id, or `call:<id>` for a call. */
  id: string
  /** The id the person's device gave a message it sent, so the copy shown at once is replaced by the stored one. */
  cid?: string
  at: string
  /** When Impulse took up a message the person wrote in the app: "Read 3:18 am" under it. Not set until it has. */
  readAt?: string
  /** 'me', 'impulse', or in a group the id of the member who wrote it. */
  from: string
  /** Where it was said: app, whatsapp, messages, telegram, email, or call. */
  channel: string
  kind: 'text' | 'voice' | 'location' | 'email' | 'call' | 'note'
  text: string
  files?: ChatFile[]
  audio?: ChatFile
  location?: { lat: number; lon: number; label?: string; address?: string }
  /** This person starred it; it was passed on from another chat. */
  starred?: boolean
  forwarded?: boolean
  /** The message this one answers, as a quoted line. */
  reply?: { id: string; text: string; from: string }
  /** The thread it is in, in the person's own chat with Impulse: its name once Impulse has given one, and its size. */
  topic?: ChatTopic
  /** Reactions put on this message, by either side. */
  reactions?: Array<{ emoji: string; from: string }>
  email?: { subject: string; who: string }
  call?: {
    medium: 'phone' | 'whatsapp' | 'app'
    theyCalled: boolean
    seconds: number
    answered: boolean
    transcript: string
    /**
     * Set when the call was to a trusted person's Impulse and not between the person and their own. `theirs` is true
     * when the person called that person's Impulse, and false when that person called this one's.
     */
    other?: { name: string; theirs: boolean }
  }
  /** The picture card under a link: undefined until it has been made, null when the page has none. */
  preview?: Preview | null
  /** A link in it whose card can be asked for. */
  link?: string
  /** A card to draw in its place, where the client draws cards. */
  card?: ChatCard
}

/** A new id for a message written on this device. */
export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`
}

/** Where a message was said, as a label. None for the app itself. */
export const CHANNEL_NAME: Record<string, string> = { whatsapp: 'WhatsApp', messages: 'Messages', telegram: 'Telegram', email: 'Email' }

/** A local calendar day as a whole number, so days apart are counted by the calendar, never by 24-hour spans. */
const calendarDay = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000

/**
 * The pill over each day: Today, Yesterday, a weekday within the week, else the date. Counted in calendar days, as
 * WhatsApp counts them: a weekday name only for two to six days ago, so the same weekday last week (seven days ago,
 * whatever the hour) is a date and never reads as today's name.
 */
export function dayLabel(at: string | Date, now = new Date(), locale?: string): string {
  const d = new Date(at)
  const days = calendarDay(now) - calendarDay(d)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days > 1 && days < 7) return d.toLocaleDateString(locale, { weekday: 'long' })
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/** The day a message belongs to, as a key. */
export const dayKey = (at: string | Date) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

/** The time inside a bubble. */
export const timeLabel = (at: string | Date, locale?: string) => new Date(at).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })

/** A call's length as a messenger says it: "45 sec", "3 min", "1 hr 5 min". */
export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`
  const m = Math.round(seconds / 60)
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} hr${m % 60 ? ` ${m % 60} min` : ''}`
}

/** "0:07", "1:32": the length of a voice note or a call in progress. */
export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`

/** The words on a call row. */
export function callLabel(c: NonNullable<ChatItem['call']>): { title: string; detail: string; missed: boolean } {
  if (c.other) {
    const title = c.other.theirs ? `Call with ${c.other.name}'s Impulse` : `${c.other.name} called your Impulse`
    return { title, detail: c.answered ? duration(c.seconds) : 'No answer', missed: false }
  }
  const where = c.medium === 'whatsapp' ? 'WhatsApp call' : c.medium === 'app' ? 'Voice call' : 'Phone call'
  // A call the person made that no one answered is that kind of call, with "No answer", as WhatsApp writes it.
  if (!c.answered && c.theyCalled) return { title: where, detail: 'No answer', missed: false }
  if (!c.answered) return { title: `Missed ${where.toLowerCase()}`, detail: 'No answer', missed: !c.theyCalled }
  return { title: where, detail: duration(c.seconds), missed: false }
}

/** A file's size as people read it. */
export function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** The short name of a file's type, for the document row ("PDF", "DOCX"). */
export function fileType(f: Pick<ChatFile, 'mime' | 'name'>): string {
  const ext = f.name?.match(/\.([a-z0-9]{1,5})$/i)?.[1]
  if (ext) return ext.toUpperCase()
  const sub = f.mime.split('/')[1] ?? 'file'
  return (sub === 'pdf' ? 'PDF' : sub.replace(/^vnd\..*$/, 'FILE').replace(/^x-/, '')).toUpperCase().slice(0, 5)
}

export const isImage = (f: Pick<ChatFile, 'mime'>) => /^image\//.test(f.mime)
export const isVideo = (f: Pick<ChatFile, 'mime'>) => /^video\//.test(f.mime)

export type Piece = { text: string } | { link: string }
/** Text cut into plain words and links, so links can be tapped. */
/** Endings a bare address is recognised by (WhatsApp links autonomiclabs.io but not impulse.you). */
const BARE_ENDINGS = 'com|net|org|io|co|in|ai|app|dev|me|info|biz|xyz|gg|tv|ly|us|uk|de|fr|es|it|nl|eu|ca|au|edu|gov|so|sh|to|cc|page|site|store|shop|tech|online|link|live|news|blog|cloud|design|club'
export function linkify(text: string): Piece[] {
  const out: Piece[] = []
  // As WhatsApp finds them: full addresses, www. ones, and bare ones that end in a well-known ending
  // (autonomiclabs.io); a less common ending such as .you is left as words, as WhatsApp leaves it.
  const re = new RegExp(`\\bhttps?:\\/\\/[^\\s<>"')\\]]+|\\bwww\\.[^\\s<>"')\\]]+\\.[a-z]{2,}[^\\s<>"')\\]]*|(?<![@\\w.\\/-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${BARE_ENDINGS})\\b(?:\\/[^\\s<>"')\\]]*)?`, 'gi')
  let last = 0
  for (const m of text.matchAll(re)) {
    let link = m[0]
    const trail = link.match(/[.,;:!?]+$/)?.[0] ?? ''
    if (trail) link = link.slice(0, -trail.length)
    const at = m.index ?? 0
    if (at > last) out.push({ text: text.slice(last, at) })
    out.push({ link })
    last = at + link.length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}
export const href = (link: string) => (/^https?:\/\//i.test(link) ? link : `https://${link}`)

/** *bold*, _italic_, ~strike~ and `code`, as WhatsApp formats them. */
export type Styled = { text: string; b?: boolean; i?: boolean; s?: boolean; code?: boolean }
export function styled(text: string): Styled[] {
  const out: Styled[] = []
  const re = /(^|[\s(])([*_~`])(?=\S)([^\n]*?\S)\2(?=$|[\s.,;:!?)])/g
  let last = 0
  for (const m of text.matchAll(re)) {
    const at = (m.index ?? 0) + m[1]!.length
    if (at > last) out.push({ text: text.slice(last, at) })
    const mark = m[2]!
    out.push({ text: m[3]!, ...(mark === '*' ? { b: true } : mark === '_' ? { i: true } : mark === '~' ? { s: true } : { code: true }) })
    last = at + m[3]!.length + 2
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

/**
 * One emoji as a person counts it, where Intl.Segmenter is missing (Firefox before 125): a flag's two letters, and a
 * skin tone, variation selector, keycap, tag or anything after a zero-width joiner, go with the emoji before them.
 */
const EMOJI = /\p{Regional_Indicator}{2}|.(?:[\p{Emoji_Modifier}\uFE0E\uFE0F\u20E3\u{E0020}-\u{E007F}]|\u200D.)*/gsu

/** Only emoji, three or fewer: drawn large without a bubble, as WhatsApp does. */
export function bigEmoji(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 24) return false
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s)+$/u.test(t)) return false
  const bare = t.replace(/\s/g, '')
  const seg = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(bare)].length : (bare.match(EMOJI)?.length ?? 0)
  return seg <= 3 && !/^[0-9#*]+$/.test(t)
}

export interface Placed {
  item: ChatItem
  /** First of a run from the same side: it gets the bubble's tail and a little more room above. */
  first: boolean
  /** Last of a run from the same side: on an iPhone the tail is drawn at the bottom of this one. */
  last: boolean
  /** Where it was said, shown when it changes from the message before and is not the app. */
  label?: string
}
/** The conversation cut into days, each message knowing whether it starts a run and whether to label its app. */
export function placeAll(items: ChatItem[], o: { /** Name the app a message came from where it changes (the Android app does; the web chat does not, the owner 2026-12-13). */ apps?: boolean } = {}): Array<{ day: string; at: string; rows: Placed[] }> {
  const apps = o.apps !== false
  const days: Array<{ day: string; at: string; rows: Placed[] }> = []
  let prev: ChatItem | undefined
  let lastChannel = 'app'
  for (const item of items) {
    const key = dayKey(item.at)
    if (!days.length || days.at(-1)!.day !== key) {
      days.push({ day: key, at: item.at, rows: [] })
      prev = undefined
    }
    const inline = item.kind === 'call' || item.kind === 'note'
    // A run is one sender's messages one after another, however far apart in time, as WhatsApp groups them (the owner,
    // 2026-12-04; Campfire's five-minute break is gone). A call is in its caller's run like any message (the owner:
    // the spacing is the same for every kind); only a note of the chat's own (someone joined) stands apart.
    const first = !prev || item.kind === 'note' || prev.kind === 'note' || prev.from !== item.from
    let label: string | undefined
    if (!inline) {
      if (apps && item.channel !== lastChannel && CHANNEL_NAME[item.channel]) label = CHANNEL_NAME[item.channel]
      lastChannel = item.channel
    }
    days.at(-1)!.rows.push({ item, first: first || !!label, last: true, ...(label ? { label } : {}) })
    prev = item
  }
  // A message is the last of its run when the next one in the day starts a new run.
  for (const d of days) for (let i = 0; i < d.rows.length - 1; i++) d.rows[i]!.last = d.rows[i + 1]!.first
  return days
}

/** Two lists of the conversation made one: by id, the newer copy winning, in time order. */
export function merge(a: ChatItem[], b: ChatItem[]): ChatItem[] {
  const by = new Map<string, ChatItem>()
  for (const x of a) by.set(x.id, x)
  for (const x of b) by.set(x.id, x)
  return [...by.values()].sort((x, y) => x.at.localeCompare(y.at) || x.id.localeCompare(y.id))
}

/** The word under the name in the header. */
export const presence = (busy: boolean, typingWord = 'typing…') => (busy ? typingWord : 'online')

/** An address for a shared location that opens the phone's own map. */
export const mapLink = (lat: number, lon: number, ios = false) => (ios ? `https://maps.apple.com/?q=${lat},${lon}` : `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`)

export interface TypedCard { url: string; title: string; site: string; image?: string; description?: string }
/** The first web link in what is being typed, once it is complete: followed by a space or a new line, or typing has paused (`settled`). */
export function typedLink(text: string, settled: boolean): string | undefined {
  const m = /(https?:\/\/[^\s<>"')\]]+)(\s)?/.exec(text)
  if (!m) return undefined
  if (!m[2] && !settled) return undefined
  const url = m[1]!.replace(/[.,;:!?]+$/, '')
  try {
    return new URL(url).hostname.includes('.') ? url : undefined
  } catch {
    return undefined
  }
}

/** A link's address as WhatsApp writes it under a card: the host, without "www.". */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * A message's lines, with WhatsApp's lists picked out: a line starting "1. " (or "1) ") is numbered, one starting
 * "- ", "* " or "• " is a bullet. Those are drawn with a hanging indent, so a wrapped line lines up under the
 * words, not under the number. Other lines stay together as written.
 */
export type Block = { text: string } | { marker: string; text: string }
export function blocksOf(text: string): Block[] {
  const out: Block[] = []
  let plain: string[] = []
  const flush = () => {
    if (plain.length) out.push({ text: plain.join('\n') })
    plain = []
  }
  for (const line of text.split('\n')) {
    const m = /^\s{0,3}(\d{1,3}[.)]|[-*•])\s+(\S.*)$/.exec(line)
    if (m) {
      flush()
      out.push({ marker: /^\d/.test(m[1]!) ? m[1]! : '•', text: m[2]! })
    } else plain.push(line)
  }
  flush()
  return out
}
