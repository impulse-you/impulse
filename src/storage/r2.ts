// Cloudflare R2 (S3-compatible) for browser profiles, memory exports,
// generated pages and encrypted files between agents.
import { AwsClient } from 'aws4fetch'
import { config, need } from '../config.ts'
import { safeKey } from './keys.ts'
import { seal, unseal } from '../vault/kms.ts'
import type { ProfileStore } from '../computer/e2b.ts'
import { within } from '../http.ts'

let client: AwsClient | undefined

function r2(): AwsClient {
  client ??= new AwsClient({
    accessKeyId: need('R2_ACCESS_KEY_ID'),
    secretAccessKey: need('R2_SECRET_ACCESS_KEY'),
    service: 's3',
    region: 'auto',
  })
  return client
}

/**
 * One request to storage, within its time (http.ts). `read` takes the body inside that time as well, so a download
 * that stalls half way is given up on too; a stream handed on (openObject) is timed only until it starts.
 */
function call<T = Response>(target: string, init: RequestInit, read?: (r: Response) => Promise<T>): Promise<T> {
  return within('r2', async (signal) => {
    const r = await r2().fetch(target, { ...init, signal: init.signal ? AbortSignal.any([init.signal, signal]) : signal })
    return read ? read(r) : (r as T)
  })
}

function url(key: string): string {
  // A key that steps out of its folder ("..") is read as a path and reaches another key: never here (storage/keys.ts).
  if (!safeKey(key)) throw new Error('bad storage key')
  return `https://${need('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com/${config.r2.bucket}/${key.split('/').map(encodeURIComponent).join('/')}`
}

export async function putObject(key: string, body: Uint8Array | string, contentType = 'application/octet-stream', meta: Record<string, string> = {}) {
  const headers: Record<string, string> = { 'content-type': contentType }
  for (const [k, v] of Object.entries(meta)) headers[`x-amz-meta-${k}`] = v
  await call(url(key), { method: 'PUT', body: typeof body === 'string' ? body : new Blob([new Uint8Array(body)]), headers }, async (r) => {
    if (!r.ok) throw new Error(`R2 put ${key} failed: ${r.status} ${await r.text()}`)
  })
}

export async function getObject(key: string): Promise<{ data: Uint8Array; meta: Record<string, string>; contentType: string } | undefined> {
  return call(url(key), {}, async (r) => {
    if (r.status === 404) return undefined
    if (!r.ok) throw new Error(`R2 get ${key} failed: ${r.status}`)
    const meta: Record<string, string> = {}
    r.headers.forEach((v, k) => {
      if (k.startsWith('x-amz-meta-')) meta[k.slice(11)] = v
    })
    return { data: new Uint8Array(await r.arrayBuffer()), meta, contentType: r.headers.get('content-type') ?? 'application/octet-stream' }
  })
}

/**
 * A file's bytes as they come, not all in memory: the whole of it, or the part a Range names (the answer is then 206
 * with its content-range, or 416 when the range is past the end). A video is tens of megabytes and many people may
 * be loading one at once.
 */
export function openObject(key: string, o: { range?: string; signal?: AbortSignal } = {}): Promise<Response> {
  return call(url(key), { headers: o.range ? { range: o.range } : {}, ...(o.signal ? { signal: o.signal } : {}) })
}

/** A file's size, type and metadata without its bytes (an S3 HEAD): nothing of its body is downloaded. */
export async function headObject(key: string): Promise<{ size: number; contentType: string; meta: Record<string, string> } | undefined> {
  const r = await call(url(key), { method: 'HEAD' })
  if (r.status === 404) return undefined
  if (!r.ok) throw new Error(`R2 head ${key} failed: ${r.status}`)
  const meta: Record<string, string> = {}
  r.headers.forEach((v, k) => {
    if (k.startsWith('x-amz-meta-')) meta[k.slice(11)] = v
  })
  return { size: Number(r.headers.get('content-length') ?? 0), contentType: r.headers.get('content-type') ?? 'application/octet-stream', meta }
}

/**
 * Stores a file as it arrives, never holding more than a piece of it. Storage needs its exact size up front; a body
 * that turns out shorter or longer than `size` fails and nothing is kept.
 */
export async function putStream(key: string, body: ReadableStream<Uint8Array>, size: number, contentType = 'application/octet-stream') {
  // The body comes as fast as the person's phone sends it, so this gets longer than one request to storage.
  await within('r2', async (signal) => {
    const r = await r2().fetch(url(key), {
      method: 'PUT',
      body,
      // Not hashed for the signature: that would need the whole file first.
      headers: { 'content-type': contentType, 'content-length': String(size), 'x-amz-content-sha256': 'UNSIGNED-PAYLOAD' },
      duplex: 'half',
      signal,
    } as RequestInit)
    if (!r.ok) throw new Error(`R2 put ${key} failed: ${r.status} ${await r.text()}`)
  }, 10 * 60_000)
}

export async function deleteObject(key: string) {
  const r = await call(url(key), { method: 'DELETE' })
  if (!r.ok && r.status !== 404) throw new Error(`R2 delete ${key} failed: ${r.status}`)
}

/** Every key under a prefix (S3 ListObjectsV2, following continuation tokens). */
export async function listKeys(prefix: string): Promise<string[]> {
  return (await listObjects(prefix)).map((o) => o.key)
}

/** Every object under a prefix with when it was last written, as the list answers it (no read of each). */
export async function listObjects(prefix: string): Promise<Array<{ key: string; at: Date }>> {
  const out: Array<{ key: string; at: Date }> = []
  let token: string | undefined
  do {
    const q = new URLSearchParams({ 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) })
    const xml = await call(`https://${need('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com/${config.r2.bucket}?${q}`, {}, async (r) => {
      if (!r.ok) throw new Error(`R2 list ${prefix} failed: ${r.status}`)
      return r.text()
    })
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = /<Key>([^<]+)<\/Key>/.exec(m[1]!)?.[1]
      if (!key) continue
      const at = new Date(/<LastModified>([^<]+)<\/LastModified>/.exec(m[1]!)?.[1] ?? 0)
      out.push({ key: key.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'), at: Number.isNaN(at.getTime()) ? new Date(0) : at })
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([^<]+)</)?.[1] : undefined
  } while (token)
  return out
}

/** Deletes everything under a prefix; returns how many objects went. */
export async function deletePrefix(prefix: string): Promise<number> {
  const keys = await listKeys(prefix)
  // Past a key that fails, the rest are still deleted: one stuck file must not keep every other one. Then it says how
  // many failed (never which: a key names a person), so the caller can try again.
  let failed = 0
  for (const k of keys) await deleteObject(k).catch(() => failed++)
  if (failed) throw new Error(`R2 delete under a prefix left ${failed} of ${keys.length} key(s)`)
  return keys.length
}

/**
 * Chrome profiles of each user's primary browser, kept in R2. A profile is every site the person is signed in to,
 * with the live cookies as plain JSON inside (computer/e2b.ts), so it is sealed as the vault is (vault/kms.ts),
 * for this person only. A profile saved before sealing is a plain gzip archive (it starts 1f 8b): it is read as it
 * is, and the next save seals it.
 */
export class R2ProfileStore implements ProfileStore {
  private readonly objects: { get: typeof getObject; put: typeof putObject; head: typeof headObject }
  /** `objects` stands in for R2 in tests. */
  constructor(objects = { get: getObject, put: putObject, head: headObject }) {
    this.objects = objects
  }
  /** When the profile was last saved, from its metadata alone: nothing is downloaded or unsealed. */
  async savedAt(userId: string) {
    const o = await this.objects.head(`profiles/${userId}.tgz`)
    return o ? new Date(Number(o.meta['saved-at'] ?? 0)) : undefined
  }
  async get(userId: string) {
    const o = await this.objects.get(`profiles/${userId}.tgz`)
    if (!o) return undefined
    const plain = o.data[0] === 0x1f && o.data[1] === 0x8b
    const data = plain ? o.data : new Uint8Array(Buffer.from((await unseal<{ data: string }>(o.data, `profile:${userId}`)).data, 'base64'))
    return { data, savedAt: new Date(Number(o.meta['saved-at'] ?? 0)) }
  }
  async put(userId: string, data: Uint8Array, savedAt: Date) {
    const sealed = await seal({ data: Buffer.from(data).toString('base64') }, `profile:${userId}`)
    await this.objects.put(`profiles/${userId}.tgz`, sealed, 'application/octet-stream', { 'saved-at': String(savedAt.getTime()) })
  }
}
