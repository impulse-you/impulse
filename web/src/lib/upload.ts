// A file sent in Chat goes up on its own first (POST /api/chat/upload, src/web/chat.ts), and the message carries
// the key it was stored under. XMLHttpRequest rather than fetch, so the ring on its bubble can show how far it is.

/** Sends a file's bytes; answers the stored key. Progress is reported as it goes. */
export function upload(file: Blob, name: string, onProgress?: (loaded: number) => void, signal?: AbortSignal): Promise<{ key: string; url: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', '/api/chat/upload')
    x.withCredentials = true
    x.setRequestHeader('content-type', file.type || 'application/octet-stream')
    x.setRequestHeader('x-file-name', encodeURIComponent(name))
    x.upload.onprogress = (e) => onProgress?.(e.loaded)
    signal?.addEventListener('abort', () => x.abort())
    x.onabort = () => reject(new DOMException('Stopped', 'AbortError'))
    x.onload = () => {
      const data = (() => {
        try {
          return JSON.parse(x.responseText) as { key?: string; url?: string; error?: string }
        } catch {
          return {}
        }
      })()
      if (x.status >= 200 && x.status < 300 && data.key) resolve({ key: data.key, url: data.url ?? '' })
      else reject(new Error(data.error ?? "That file didn't go through."))
    }
    x.onerror = () => reject(new Error("That file didn't go through. Check your connection."))
    x.send(file)
  })
}
