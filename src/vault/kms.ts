// Envelope encryption for the vault (R5, R6.1). Each item gets its own
// random data key (AES-256-GCM); the data key is wrapped by Google Cloud KMS
// (key vault-kek), so the database alone never decrypts anything. The item's
// owner and id are bound in as additional data, so a sealed blob cannot be
// moved to another item or person.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { config } from '../config.ts'
import { accessToken } from '../gcp.ts'
import { fetchWith } from '../http.ts'

/** Wraps and unwraps data keys: Google Cloud KMS in production, a local key in tests. */
export interface Kek {
  wrap(dek: Uint8Array): Promise<Uint8Array>
  unwrap(wrapped: Uint8Array): Promise<Uint8Array>
}

export class GoogleKms implements Kek {
  private readonly key: string
  constructor(key = config.kms.key) {
    if (!key) throw new Error('GCP_KMS_KEY is not set')
    this.key = key
  }
  private async call(op: 'encrypt' | 'decrypt', body: Record<string, string>): Promise<Record<string, string>> {
    const r = await fetchWith('kms', `https://cloudkms.googleapis.com/v1/${this.key}:${op}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const d = (await r.json()) as Record<string, any>
    if (!r.ok) throw new Error(`KMS ${op} ${r.status}: ${d.error?.message ?? ''}`)
    return d
  }
  async wrap(dek: Uint8Array) {
    const d = await this.call('encrypt', { plaintext: Buffer.from(dek).toString('base64') })
    return new Uint8Array(Buffer.from(d.ciphertext!, 'base64'))
  }
  async unwrap(wrapped: Uint8Array) {
    const d = await this.call('decrypt', { ciphertext: Buffer.from(wrapped).toString('base64') })
    return new Uint8Array(Buffer.from(d.plaintext!, 'base64'))
  }
}

/** A key held in memory: for tests only. */
export class LocalKek implements Kek {
  private readonly key: Buffer
  constructor(key: Uint8Array = randomBytes(32)) {
    this.key = Buffer.from(key)
  }
  async wrap(dek: Uint8Array) {
    return gcm(this.key, dek, Buffer.from('kek'))
  }
  async unwrap(w: Uint8Array) {
    return ungcm(this.key, w, Buffer.from('kek'))
  }
}

function gcm(key: Buffer, plain: Uint8Array, aad: Buffer): Uint8Array {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(aad)
  const ct = Buffer.concat([c.update(plain), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), ct])
}

function ungcm(key: Buffer, sealed: Uint8Array, aad: Buffer): Uint8Array {
  const b = Buffer.from(sealed)
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  d.setAAD(aad)
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()])
}

let kek: Kek | undefined
export function defaultKek(): Kek {
  kek ??= new GoogleKms()
  return kek
}
export function setKek(k: Kek | undefined) {
  kek = k
}

/** Seals a JSON value: [1][wrapped length u16][wrapped key][iv|tag|ciphertext]. */
export async function seal(value: unknown, aad: string, k: Kek = defaultKek()): Promise<Uint8Array> {
  const dek = randomBytes(32)
  const wrapped = await k.wrap(dek)
  const body = gcm(dek, Buffer.from(JSON.stringify(value)), Buffer.from(aad))
  dek.fill(0)
  const head = Buffer.alloc(3)
  head.writeUInt8(1, 0)
  head.writeUInt16BE(wrapped.length, 1)
  return Buffer.concat([head, Buffer.from(wrapped), Buffer.from(body)])
}

export async function unseal<T = unknown>(sealed: Uint8Array, aad: string, k: Kek = defaultKek()): Promise<T> {
  const b = Buffer.from(sealed)
  if (b.readUInt8(0) !== 1) throw new Error('unknown vault format')
  const n = b.readUInt16BE(1)
  const dek = Buffer.from(await k.unwrap(b.subarray(3, 3 + n)))
  try {
    return JSON.parse(Buffer.from(ungcm(dek, b.subarray(3 + n), Buffer.from(aad))).toString('utf8')) as T
  } finally {
    dek.fill(0)
  }
}
