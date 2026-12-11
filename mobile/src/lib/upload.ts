// Putting a file from the phone into Impulse's storage, as the web client does (POST /api/chat/upload): the bytes
// as the body, with what kind of file it is and its name. The answer is the key a message then names. The server
// keeps the body exactly as it arrives and asks for its length up front, so the file goes as raw bytes, never as a
// form. The phone's own upload reads it from disk as it sends, so a long video is never held in memory.
import { Platform } from 'react-native'
import { File, UploadType } from 'expo-file-system'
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

export async function upload(uri: string, mime: string, name: string, onProgress?: (done: number) => void): Promise<{ key: string; url: string }> {
  const file = new File(uri)
  const head = headers({ 'content-type': mime, 'x-file-name': encodeURIComponent(name) })
  const to = `${API}/api/chat/upload`
  let status: number
  let text: string
  try {
    if (Platform.OS === 'web') {
      // A browser, where the app is only run to look at a screen: the bytes are small and go from memory.
      const r = await fetch(to, { method: 'POST', headers: head, body: new Uint8Array(await file.arrayBuffer()) })
      status = r.status
      text = await r.text()
    } else {
      const r = await file.upload(to, { httpMethod: 'POST', uploadType: UploadType.BINARY_CONTENT, headers: head, onProgress: (p) => onProgress?.(p.totalBytes > 0 ? Math.min(1, p.bytesSent / p.totalBytes) : 0) })
      status = r.status
      text = r.body
    }
  } catch {
    throw new ApiError(OFFLINE, 0)
  }
  let data: { key?: string; url?: string; error?: string } = {}
  try {
    data = JSON.parse(text) as typeof data
  } catch {
    /* an answer that is not ours is a failure below */
  }
  if (status < 200 || status >= 300 || !data.key || !data.url) throw new ApiError(String(data.error ?? 'That did not go up. Please try again.'), status)
  onProgress?.(1)
  return { key: data.key, url: data.url }
}
