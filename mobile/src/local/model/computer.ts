// The model on a developer's computer, for Expo Go and development builds (`npm run model` in mobile/ starts it).
// It is llama.cpp's own server running the same Gemma file the phone runs, asked through its OpenAI-shaped chat
// route, so what is tried in Expo Go is the same model, the same prompts and the same schemas as on the phone. Never
// in a release build: pick.ts allows it only when __DEV__ is true.
import file from './file.json'
import { ModelError, type Ask, type LocalModel } from './types'

/** How long one answer may take before it is given up. A step on a slow computer can take a while. */
const TIMEOUT_MS = 180_000

export function computerModel(base: string, fetchImpl: typeof fetch = fetch): LocalModel {
  // The computer runs whichever file `npm run model` was given; the phone's choice of size does not apply there.
  const url = `${base.replace(/\/$/, '')}/v1/chat/completions`
  let current: AbortController | undefined
  return {
    name: 'Gemma 4 on your computer',
    window: file.window,
    async ask(a: Ask) {
      const mine = new AbortController()
      current = mine
      const stop = () => mine.abort()
      a.signal?.addEventListener('abort', stop)
      const timer = setTimeout(stop, TIMEOUT_MS)
      let r: Response
      try {
        r = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: mine.signal,
          body: JSON.stringify({
            messages: [{ role: 'system', content: a.system }, { role: 'user', content: a.prompt }],
            max_tokens: a.maxTokens,
            temperature: a.temperature ?? 0,
            ...(a.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: a.schema } } } : {}),
            // Gemma 4 can think before it answers. Each job here is small and the window is shared, so it answers at once.
            chat_template_kwargs: { enable_thinking: false },
          }),
        })
      } catch {
        if (mine.signal.aborted) throw new ModelError('stopped', 'The answer was stopped.')
        throw new ModelError('unavailable', 'The model on your computer could not be reached. Start it with npm run model in mobile, on the same Wi-Fi.')
      } finally {
        clearTimeout(timer)
        a.signal?.removeEventListener('abort', stop)
        if (current === mine) current = undefined
      }
      const data = (await r.json().catch(() => ({}))) as { choices?: Array<{ message?: { content?: string } }>; error?: { message?: string } }
      if (!r.ok) {
        const said = data.error?.message ?? ''
        if (/context|too long|exceed/i.test(said)) throw new ModelError('too_long', 'That was too long for the model to read at once.')
        if (r.status === 503 || r.status === 429) throw new ModelError('busy', 'The model is busy.')
        throw new ModelError('unavailable', said || `The model answered ${r.status}.`)
      }
      return data.choices?.[0]?.message?.content ?? ''
    },
    async stop() {
      current?.abort()
    },
  }
}
