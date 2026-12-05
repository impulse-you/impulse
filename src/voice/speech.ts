// Voice notes (R2.5, R2.6): speech to text in any language, with OpenAI's
// transcription model, and OpenAI's text to speech. Voice notes Impulse sends
// are read by the engine in tts.ts (Google's Gemini TTS); OpenAI's, here, is
// the other engine it can use until that model shuts down.
import { config, need } from '../config.ts'
import { fetchWith } from '../http.ts'

const API = 'https://api.openai.com/v1'
export const STT_MODEL = process.env.IMPULSE_STT_MODEL ?? 'gpt-4o-transcribe'
export const TTS_MODEL = process.env.IMPULSE_TTS_MODEL ?? 'gpt-4o-mini-tts'

function headers(): Record<string, string> {
  return { authorization: `Bearer ${need('OPENAI_API_KEY')}`, ...(config.openaiProject ? { 'openai-project': config.openaiProject } : {}) }
}

export async function transcribe(audio: Uint8Array, mime: string): Promise<{ text: string; language?: string }> {
  const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mpeg') || mime.includes('mp3') ? 'mp3' : mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') ? 'm4a' : mime.includes('wav') ? 'wav' : mime.includes('webm') ? 'webm' : 'ogg'
  const form = new FormData()
  form.set('file', new Blob([Buffer.from(audio)], { type: mime }), `note.${ext}`)
  form.set('model', STT_MODEL)
  form.set('response_format', 'json')
  const r = await fetchWith('speech', `${API}/audio/transcriptions`, { method: 'POST', headers: headers(), body: form })
  const d = (await r.json()) as { text?: string; language?: string; error?: { message: string } }
  if (!r.ok) throw new Error(`transcription ${r.status}: ${d.error?.message}`)
  return { text: d.text ?? '', ...(d.language ? { language: d.language } : {}) }
}

/** Speech as OGG/Opus. `style` steers language, accent and tone, e.g. "Hindi, warm, an Indian accent". */
export async function speak(text: string, style?: string, voice = 'alloy', format: 'opus' | 'mp3' = 'opus'): Promise<Uint8Array> {
  const r = await fetchWith('tts', `${API}/audio/speech`, {
    method: 'POST',
    headers: { ...headers(), 'content-type': 'application/json' },
    body: JSON.stringify({ model: TTS_MODEL, voice, input: text, response_format: format, ...(style ? { instructions: `Speak naturally, like a friendly assistant leaving a voice note. ${style}` } : {}) }),
  })
  if (!r.ok) throw new Error(`speech ${r.status}: ${await r.text()}`)
  return new Uint8Array(await r.arrayBuffer())
}
