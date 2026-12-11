// Putting a file from the phone into Impulse's storage, as the web client does (POST /api/chat/upload): the bytes
// as the body, with what kind of file it is and its name. The answer is the key a message then names. Only a voice
// note goes up this way for now: attaching files is not offered yet (issue #348).
import { File } from 'expo-file-system'
import { ApiError, headers, OFFLINE } from './api'
import { API } from './env'

/** A file's size on the phone, or nothing when it cannot be read. */
export function sizeOf(uri: string): number | undefined {
  try {
    const n = new File(uri).size
    return n > 0 ? n : undefined
  } catch {
    return undefined
  }
}

export async function upload(uri: string, mime: string, name: string): Promise<{ key: string; url: string }> {
  const bytes = new Uint8Array(await new File(uri).arrayBuffer())
  let r: Response
  try {
    r = await fetch(`${API}/api/chat/upload`, { method: 'POST', headers: headers({ 'content-type': mime, 'x-file-name': encodeURIComponent(name) }), body: bytes })
  } catch {
    throw new ApiError(OFFLINE, 0)
  }
  const data = (await r.json().catch(() => ({}))) as { key?: string; url?: string; error?: string }
  if (!r.ok || !data.key || !data.url) throw new ApiError(String(data.error ?? 'That did not go up. Please try again.'), r.status)
  return { key: data.key, url: data.url }
}
