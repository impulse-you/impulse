// Impulse to Impulse with no server: each phone has a key pair made on it, and what one Impulse sends another travels
// as a code inside an ordinary message the person sends themselves (any messaging app, from the share sheet), or as
// an impulse:// link where the app makes links tappable. A connect code carries the sender's public key and what they
// say about themselves; a message is sealed to the other person's key (NaCl box, tweetnacl), so only that phone can
// open it, and only from someone it already trusts, which also proves who sent it.
import nacl from 'tweetnacl'

/** Base64 without padding, safe in a link. Written out because a phone's engine may lack Buffer. */
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
export function b64(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += ABC[(n >> 18) & 63]! + ABC[(n >> 12) & 63]! + (i + 1 < bytes.length ? ABC[(n >> 6) & 63]! : '') + (i + 2 < bytes.length ? ABC[n & 63]! : '')
  }
  return out
}
export function unb64(s: string): Uint8Array {
  const clean = s.replace(/[^A-Za-z0-9\-_]/g, '')
  const out: number[] = []
  for (let i = 0; i < clean.length; i += 4) {
    const v = [0, 1, 2, 3].map((k) => (i + k < clean.length ? ABC.indexOf(clean[i + k]!) : 0))
    const n = (v[0]! << 18) | (v[1]! << 12) | (v[2]! << 6) | v[3]!
    out.push((n >> 16) & 255)
    if (i + 2 < clean.length) out.push((n >> 8) & 255)
    if (i + 3 < clean.length) out.push(n & 255)
  }
  return new Uint8Array(out)
}
const utf8 = (s: string) => new TextEncoder().encode(s)
const fromUtf8 = (b: Uint8Array) => new TextDecoder().decode(b)

export interface Identity { publicKey: Uint8Array; secretKey: Uint8Array }
export const newIdentity = (): Identity => nacl.box.keyPair()

/** What a connect code says: the sender's key, and their name, number and address as they gave them. */
export interface Card { key: string; name: string; phone?: string; email?: string; /** This answers a code of yours: you are now connected both ways. */ accept?: boolean }

const CONNECT = 'IMPC1.'
const MESSAGE = 'IMPM1.'

export function connectCode(c: Card): string {
  return CONNECT + b64(utf8(JSON.stringify({ k: c.key, n: c.name, ...(c.phone ? { p: c.phone } : {}), ...(c.email ? { e: c.email } : {}), ...(c.accept ? { a: 1 } : {}) })))
}

/** A message for one person's Impulse: sealed to their key, signed by being openable only with yours. */
export function sealFor(to: string, mine: Identity, body: unknown): string {
  const nonce = nacl.randomBytes(nacl.box.nonceLength)
  const box = nacl.box(utf8(JSON.stringify(body)), nonce, unb64(to), mine.secretKey)
  return MESSAGE + b64(mine.publicKey) + '.' + b64(nonce) + '.' + b64(box)
}

export type Found = { kind: 'connect'; card: Card } | { kind: 'message'; from: string; open: (mine: Identity) => unknown }

/** Finds a code in pasted text or a link (impulse://c/… or impulse://m/…), or nothing. */
export function findCode(text: string): Found | undefined {
  const link = text.match(/impulse:\/\/([cm])\/([A-Za-z0-9\-_.]+)/)
  const raw = link ? (link[1] === 'c' ? CONNECT : MESSAGE) + link[2] : text.match(/IMP[CM]1\.[A-Za-z0-9\-_.]+/)?.[0]
  if (!raw) return undefined
  if (raw.startsWith(CONNECT)) {
    try {
      const j = JSON.parse(fromUtf8(unb64(raw.slice(CONNECT.length)))) as { k?: string; n?: string; p?: string; e?: string; a?: number }
      if (typeof j.k !== 'string' || unb64(j.k).length !== nacl.box.publicKeyLength || typeof j.n !== 'string') return undefined
      return { kind: 'connect', card: { key: j.k, name: j.n.slice(0, 80), ...(j.p ? { phone: String(j.p).slice(0, 30) } : {}), ...(j.e ? { email: String(j.e).slice(0, 120) } : {}), ...(j.a ? { accept: true } : {}) } }
    } catch {
      return undefined
    }
  }
  const [from, nonce, box] = raw.slice(MESSAGE.length).split('.')
  if (!from || !nonce || !box) return undefined
  return {
    kind: 'message',
    from,
    open(mine) {
      const opened = nacl.box.open(unb64(box), unb64(nonce), unb64(from), mine.secretKey)
      if (!opened) throw new Error('This message is not for this phone, or it was changed on the way.')
      return JSON.parse(fromUtf8(opened))
    },
  }
}

/** The link form of a code, for where links are tapped. */
export const linkOf = (code: string) => (code.startsWith(CONNECT) ? `impulse://c/${code.slice(CONNECT.length)}` : `impulse://m/${code.slice(MESSAGE.length)}`)

/** What a trusted person may learn, from the person's own words. Free or busy is where everyone starts. */
export type Access = 'nothing' | 'free_busy' | 'calendar' | 'everything'
export function accessOf(words: string): Access {
  const w = words.toLowerCase()
  if (/\b(nothing|no access|stop sharing|don'?t share|not share)\b/.test(w)) return 'nothing'
  if (/\b(everything|all of it|full access|anything they ask)\b/.test(w)) return 'everything'
  if (/\b(calendar|schedule|events|plans)\b/.test(w) && !/\bonly (when|if) (i'?m|i am) free\b|free or busy|free\/busy/.test(w)) return 'calendar'
  return 'free_busy'
}
/** What each kind of question needs. Passing on a message needs only being trusted. */
export const NEEDS: Record<'free' | 'events' | 'message', Access[]> = {
  free: ['free_busy', 'calendar', 'everything'],
  events: ['calendar', 'everything'],
  message: ['free_busy', 'calendar', 'everything'],
}
export const ACCESS_WORDS: Record<Access, string> = {
  nothing: 'nothing',
  free_busy: 'when you are free or busy, not what or why',
  calendar: 'what is on your calendar',
  everything: 'anything you would tell them yourself',
}
