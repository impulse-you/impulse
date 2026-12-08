// Keys in our storage, and the names files get from them. Parts of a key can come from outside (the name an email's
// sender gave a file), and a key is read as a path, so what may be in one is decided here, in one place.

/**
 * The folders of a person's own files, each followed by their id. A key in one of these may be sent: by a signed
 * link that opens without a login (send_image), or to a trusted contact (send_file_to_contact).
 */
export const OWN_PREFIXES = ['inbound', 'shots', 'images', 'files', 'voice']

/**
 * The folder of a person's data exports, followed by their id. Not one of OWN_PREFIXES: an export holds
 * everything Impulse keeps about them, so it is never sent as a file of theirs. It leaves only through the code
 * check and its one-use link. Erased with the account (web/account.ts PERSON_FOLDERS).
 */
export const EXPORTS_FOLDER = 'exports'

/**
 * The folder of uploads waiting to be read (an Instinct export, import/run.ts), followed by the person's id. Like an
 * export it holds everything another assistant kept about them, so it is not one of OWN_PREFIXES and is never
 * sent. Deleted once read, and erased with the account (web/account.ts PERSON_FOLDERS).
 */
export const IMPORTS_FOLDER = 'imports'

/** Where one export's zip is kept. */
export const exportKey = (userId: string, exportId: string) => `${EXPORTS_FOLDER}/${userId}/${exportId}.zip`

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

/**
 * Folders whose files are never handed out by a link, served by one, or carried from one message to another: a
 * saved browser holds every site the person is signed in to, and an export holds everything Impulse keeps about
 * them. Both leave storage only through their own paths (the cloud browser, the export's code check).
 */
const NEVER_LINKED = ['profiles', EXPORTS_FOLDER]

/** Whether a key may be signed as a link, served by one, or carried into a message. */
export function linkable(key: string): boolean {
  return safeKey(key) && !NEVER_LINKED.includes(key.split('/')[0]!)
}

/** A file's extension for its stored name: one to five letters or digits, else `fallback`. */
export function extOf(name: string | undefined, fallback = 'bin'): string {
  return name?.match(/\.([a-z0-9]{1,5})$/i)?.[1]?.toLowerCase() ?? fallback
}

/** A file name safe anywhere on the cloud computer: letters, digits, dot, dash and underscore, never a leading dot. */
export function safeName(name: string): string {
  return name.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file'
}
