// A fetch over Node's own http, for the live checks: the app's test environment replaces the global fetch with one
// that never reaches the network. Only what computer.ts uses: POST with a JSON body, and the answer's JSON.
type Req = { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }

export const httpFetch = ((url: string, init: Req = {}) =>
  new Promise((resolve, reject) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const http = require('http') as { request: (u: string, o: object, cb: (res: { statusCode: number; on: (e: string, f: (c?: unknown) => void) => void }) => void) => { on: (e: string, f: (e: Error) => void) => void; write: (b: string) => void; end: () => void; destroy: () => void } }
    const req = http.request(url, { method: init.method ?? 'GET', headers: init.headers ?? {} }, (res) => {
      const chunks: string[] = []
      res.on('data', (c) => chunks.push(String(c)))
      res.on('end', () => {
        const text = chunks.join('')
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json: async () => JSON.parse(text), text: async () => text })
      })
    })
    req.on('error', reject)
    init.signal?.addEventListener('abort', () => req.destroy())
    if (init.body) req.write(init.body)
    req.end()
  })) as unknown as typeof fetch
