// Whether an address asked for in ?next= stays on Impulse. src/web/boot.ts (safeNext) applies the same rule.

const SITE = 'http://impulse.invalid'

/**
 * A path on this site, as a browser reads it, or nothing. It must start with one "/" (never "//" or "/\\", which a
 * browser reads as another site), and it must still be this site once a browser has read it: a browser drops tabs
 * and line breaks from an address, so "/\t/evil.example" would become "//evil.example".
 */
export function samePath(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return undefined
  try {
    const u = new URL(v, SITE)
    return u.origin === SITE ? u.pathname + u.search + u.hash : undefined
  } catch {
    return undefined
  }
}
