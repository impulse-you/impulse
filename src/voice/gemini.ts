// Calls on Gemini Live (Google's voice-to-voice model, on Vertex AI), chosen with
// IMPULSE_VOICE_ENGINE=gemini. Gemini has voices that speak Indian English, and
// whatever is set as the call's language; OpenAI's realtime voices only sound
// American, whatever they are told.
//
// The phone side is unchanged: the provider streams 8 kHz μ-law. Gemini takes
// 16-bit PCM in (at any rate it is told) and speaks 24 kHz PCM, which is turned
// back into 8 kHz μ-law for the phone.
import { accessToken, serviceAccount } from '../gcp.ts'
import { ceilings } from '../safety/limits.ts'
import { beatMs, type CallPlan } from './calls.ts'
import { genderLine, genderOf, geminiVoice, voiceEngine } from './persona.ts'

export { geminiVoice, voiceEngine }

/** How long Gemini Live has to be ready before a call goes to the other voice. */
const setupMs = () => Number(process.env.IMPULSE_GEMINI_SETUP_MS ?? 8000)
export const geminiModel = () => process.env.IMPULSE_GEMINI_MODEL ?? 'gemini-3.8-live'
const location = () => process.env.IMPULSE_GEMINI_LOCATION ?? 'us-central1'
const project = () => process.env.IMPULSE_GEMINI_PROJECT ?? serviceAccount().project_id
const LIVE_URL = () => `wss://${location()}-aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent`

/** Opens the Gemini Live socket, signed in as Impulse's service account. Tests stand in for it. */
export async function openLive(): Promise<Socket> {
  const token = await accessToken()
  return new WebSocket(LIVE_URL(), { headers: { authorization: `Bearer ${token}` } } as unknown as string[])
}


// ---- Audio: μ-law <-> PCM ---------------------------------------------------

const ULAW_TO_PCM = new Int16Array(256)
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4)
  ULAW_TO_PCM[i] = u & 0x80 ? 0x84 - t : t - 0x84
}

function pcmToUlaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0
  let s = Math.min(32635, Math.abs(sample)) + 0x84
  let exp = 7
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; mask >>= 1) exp--
  const mantissa = (s >> (exp + 3)) & 0x0f
  return ~(sign | (exp << 4) | mantissa) & 0xff
}

/** Phone audio (base64 8 kHz μ-law) as base64 16-bit little-endian PCM at 8 kHz. */
export function ulawToPcm(b64: string): string {
  const u = Buffer.from(b64, 'base64')
  const out = Buffer.alloc(u.length * 2)
  for (let i = 0; i < u.length; i++) out.writeInt16LE(ULAW_TO_PCM[u[i]!]!, i * 2)
  return out.toString('base64')
}

/** Gemini's speech (base64 16-bit PCM at 24 kHz) as base64 8 kHz μ-law for the phone: every three samples averaged into one. */
export function pcm24kToUlaw(b64: string, carry: { rest: Buffer }): string {
  const pcm = Buffer.concat([carry.rest, Buffer.from(b64, 'base64')])
  const frames = Math.floor(pcm.length / 6)
  const out = Buffer.alloc(frames)
  for (let i = 0; i < frames; i++) {
    const o = i * 6
    out[i] = pcmToUlaw(Math.round((pcm.readInt16LE(o) + pcm.readInt16LE(o + 2) + pcm.readInt16LE(o + 4)) / 3))
  }
  carry.rest = pcm.subarray(frames * 6)
  return out.toString('base64')
}

// ---- The call -----------------------------------------------------------------

/** What a voice engine needs from the phone side, and gives back. */
export interface Engine {
  /** Audio from the phone (base64 8 kHz μ-law). */
  feed(payload: string): void
  /** Resolves when the call is over and its transcript has been handled. */
  done: Promise<void>
  /** Resolves false if the engine could not start, so the caller can fall back to another. */
  started: Promise<boolean>
  close(): void
}

/** Something that behaves like a browser WebSocket; tests stand in for it. */
export type Socket = Pick<WebSocket, 'send' | 'close' | 'addEventListener'>

const nudge = (text: string) => ({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } })

export function startGemini(
  plan: CallPlan,
  phone: { audio(payload: string): void; barge(): void; end(): void },
  connect: () => Promise<Socket> = openLive,
): Engine {
  const transcript: string[] = []
  let heard = ''
  let said = ''
  const flush = () => {
    if (heard.trim()) transcript.push(`Them: ${heard.trim()}`)
    if (said.trim()) transcript.push(`Impulse: ${said.trim()}`)
    heard = said = ''
  }
  let ws: Socket | undefined
  let ready = false
  let over = false
  let hello: ReturnType<typeof setTimeout> | undefined
  const carry = { rest: Buffer.alloc(0) }
  let resolveStarted!: (ok: boolean) => void
  const started = new Promise<boolean>((r) => (resolveStarted = r))
  let resolveDone!: () => void
  const done = new Promise<void>((r) => (resolveDone = r))
  const send = (x: unknown) => { if (!over) ws?.send(JSON.stringify(x)) }
  // The person's own choice on a call with them ("kore" in Settings is Gemini's "Kore"), else the call voice.
  const voice = plan.voice ? plan.voice[0]!.toUpperCase() + plan.voice.slice(1) : geminiVoice()

  // A session that never says it is ready would leave the caller in silence: past this, the call goes to the
  // other voice instead, as when Gemini cannot be reached at all. It covers signing in and connecting too.
  const setup = setTimeout(() => {
    if (ready || over) return
    console.warn(`[voice] Gemini Live was not ready after ${setupMs()} ms; giving up on it for this call`)
    finish()
  }, setupMs())
  setup.unref?.()
  const minutes = plan.maxMinutes ?? ceilings.callMinutes()
  const cap = setTimeout(() => {
    console.warn(`[voice] a call reached its limit of ${minutes} minutes and was ended`)
    plan.hangup?.()
  }, minutes * 60_000)
  cap.unref?.()

  // What has been said so far, and that the call is alive, every half a minute (CallPlan.progress).
  const beat = setInterval(() => { if (ready) void plan.progress?.([...transcript]).catch((e) => console.error('[gemini] call progress', String(e).slice(0, 160))) }, beatMs())
  beat.unref?.()

  const finish = () => {
    if (over) return
    over = true
    clearTimeout(cap)
    clearInterval(beat)
    clearTimeout(setup)
    clearTimeout(hello)
    try { ws?.close() } catch { /* already closed */ }
    if (!ready) return resolveStarted(false), resolveDone()
    flush()
    void plan.finish(transcript).catch((e) => console.error('[gemini] call not finished', e)).finally(resolveDone)
  }

  void (async () => {
    let model: string
    try {
      model = `projects/${project()}/locations/${location()}/publishers/google/models/${geminiModel()}`
      ws = await connect()
    } catch (err) {
      console.error('[voice] gemini', String(err).slice(0, 200))
      return finish()
    }
    // Given up on while it was connecting: a socket that comes late is closed, not left open.
    if (over) {
      try { ws.close() } catch { /* already closed */ }
      return
    }
    // Gemini sends its messages as binary frames: read them as bytes, in order (a Blob would need awaiting).
    if ('binaryType' in ws) (ws as { binaryType: string }).binaryType = 'arraybuffer'
    ws.addEventListener('open', () => {
      ws!.send(JSON.stringify({ setup: {
        model,
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }, ...(plan.language ? { languageCode: plan.language } : {}) },
        },
        // How it speaks of itself follows the voice it speaks in (see persona.ts): the person's own, on a call with them.
        systemInstruction: { parts: [{ text: plan.instructions + genderLine(voice, genderOf(plan.voice)) }] },
        tools: plan.tools.length ? [{ functionDeclarations: plan.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }] : [],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      } }))
    })
    ws.addEventListener('message', async (m) => {
      if (over) return
      let ev: Record<string, any>
      try {
        ev = JSON.parse(typeof m.data === 'string' ? m.data : Buffer.from(m.data as ArrayBuffer).toString('utf8'))
      } catch {
        return
      }
      if (ev.setupComplete) {
        ready = true
        resolveStarted(true)
        if (plan.greet) send(nudge('(The call has just connected. Speak first.)'))
        // A call we placed: let them say hello first, but don't leave a silent line if they say nothing.
        else if (plan.speakIfSilentMs) {
          hello = setTimeout(() => send(nudge('(They have picked up but said nothing yet. Speak now.)')), plan.speakIfSilentMs)
          hello.unref?.()
        }
        return
      }
      const sc = ev.serverContent
      if (sc) {
        if (sc.inputTranscription?.text) {
          clearTimeout(hello)
          if (said) flush()
          heard += sc.inputTranscription.text
        }
        if (sc.outputTranscription?.text) said += sc.outputTranscription.text
        for (const p of sc.modelTurn?.parts ?? []) if (p.inlineData?.data && !over) phone.audio(pcm24kToUlaw(p.inlineData.data, carry))
        // They spoke over Impulse: stop playing what was queued, as a person would stop mid-sentence.
        if (sc.interrupted) {
          carry.rest = Buffer.alloc(0)
          phone.barge()
        }
        if (sc.turnComplete) flush()
      }
      for (const call of ev.toolCall?.functionCalls ?? []) {
        let output: string
        try {
          output = await plan.run(call.name, call.args ?? {})
        } catch (err) {
          output = `Error: ${String(err).slice(0, 200)}`
        }
        send({ toolResponse: { functionResponses: [{ id: call.id, name: call.name, response: { output } }] } })
      }
      if (ev.error) console.error('[voice] gemini', JSON.stringify(ev.error).slice(0, 300))
    })
    ws.addEventListener('close', (e) => {
      if (!ready) console.error('[voice] gemini closed before it started', (e as CloseEvent).code, String((e as CloseEvent).reason ?? '').slice(0, 200))
      finish()
      if (ready) phone.end()
    })
    ws.addEventListener('error', () => {})
  })()

  return {
    feed(payload) {
      if (ready && !over) send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=8000', data: ulawToPcm(payload) } } })
    },
    done,
    started,
    close: finish,
  }
}
