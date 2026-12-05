// Keys in our storage, and the names files get from them. Parts of a key can come from outside (the name an email's
// sender gave a file), and a key is read as a path, so what may be in one is decided here, in one place.

/** The folders of a person's own files, each followed by their id. */
export const OWN_PREFIXES = ['inbound', 'shots', 'images', 'files', 'voice']

/**
 * A key with no empty, "." or ".." part. Storage reads a key as a path: "inbound/me/../../profiles/someone.tgz" is
 * "profiles/someone.tgz", someone else's saved browser. Such a key is never read or written (storage/r2.ts).
 */
export function safeKey(key: string): boolean {
  return !!key && key.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
}

/** Whether `key` is one of this person's own files: in one of their folders, with no step out of it. */
export function ownKey(userId: string, key: string): boolean {
  return !!userId && safeKey(key) && OWN_PREFIXES.some((p) => key.startsWith(`${p}/${userId}/`))
}

/** A file's extension for its stored name: one to five letters or digits, else `fallback`. */
export function extOf(name: string | undefined, fallback = 'bin'): string {
  return name?.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase() ?? fallback
}

/** A file name safe anywhere on the cloud computer: letters, digits, dot, dash and underscore, never a leading dot. */
export function safeName(name: string): string {
  return name.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file'
}
