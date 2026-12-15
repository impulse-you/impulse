// The model on the phone: the downloaded Gemma file, run by llama.rn (llama.cpp for React Native, MIT). This is the
// only file that loads llama.rn, and only inside a function: Expo Go cannot carry it, and nothing that imports this
// file may load it before the phone is known to run it.
//
// The model is loaded once and runs in llama.cpp's parallel mode with a slot per lane (types.ts LANES), each slot
// holding a full window, so the chat and a task are answered side by side from one copy of the model in memory.
// lanes.ts keeps each lane to one call at a time. When the app goes to the background on an iPhone, Apple may refuse
// the graphics chip, so onCpu() loads it again on the processor, and back.
import file from './file.json'
import { LANES, ModelError, type Ask, type LocalModel } from './types'

interface Result { text: string; content?: string; context_full?: boolean; interrupted?: boolean }
type Context = {
  parallel: {
    enable(c: { n_parallel: number; n_batch?: number }): Promise<boolean>
    completion(p: Record<string, unknown>): Promise<{ promise: Promise<Result>; stop: () => Promise<void> }>
  }
  release(): Promise<void>
}

export interface PhoneModel extends LocalModel {
  /** Runs on the processor only (true) or uses the graphics chip again (false). */
  onCpu(cpu: boolean): Promise<void>
}

/**
 * `gpu` is false on Android: llama.cpp's graphics path there (OpenCL on Snapdragon) aborted the whole app on the
 * Gemma file's first answer on a Galaxy Z Fold 7, and an abort in native code cannot be caught. The processor runs it
 * on every Android phone. An iPhone's graphics chip (Metal) is used.
 */
export function phoneModel(path: string, name: string, o: { gpu: boolean; window?: number }): PhoneModel {
  const window = o.window ?? file.window
  let context: Promise<Context> | undefined
  let cpu = !o.gpu
  const running = new Set<() => Promise<void>>()

  const open = (): Promise<Context> => {
    if (context) return context
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { initLlama } = require('llama.rn') as { initLlama: (p: Record<string, unknown>) => Promise<Context> }
    context = (async () => {
      // Naming the processor as the device is what keeps llama.rn off every graphics device; n_gpu_layers alone does not
      // on Android.
      const where = cpu ? { n_gpu_layers: 0, devices: ['CPU'] } : { n_gpu_layers: 99 }
      const c = await initLlama({ model: path, n_ctx: window * LANES, n_parallel: LANES, ...where, use_mlock: false, ctx_shift: false })
      await c.parallel.enable({ n_parallel: LANES })
      return c
    })().catch((e: unknown) => {
      context = undefined
      throw new ModelError('unavailable', `The model could not be loaded on this phone. ${e instanceof Error ? e.message : ''}`.trim())
    })
    return context
  }

  const close = async () => {
    const c = context
    context = undefined
    if (c) await (await c.catch(() => undefined))?.release().catch(() => undefined)
  }

  return {
    name: `${name} on this phone`,
    window,
    async ask(a: Ask) {
      if (a.signal?.aborted) throw new ModelError('stopped', 'The answer was stopped.')
      const c = await open()
      const req = await c.parallel.completion({
        messages: [{ role: 'system', content: a.system }, { role: 'user', content: a.prompt }],
        n_predict: a.maxTokens,
        temperature: a.temperature ?? 0,
        jinja: true,
        enable_thinking: false,
        ...(a.schema ? { response_format: { type: 'json_schema', json_schema: { strict: true, schema: a.schema } } } : {}),
      })
      const stop = () => void req.stop().catch(() => undefined)
      running.add(req.stop)
      a.signal?.addEventListener('abort', stop)
      try {
        const r = await req.promise
        if (r.interrupted || a.signal?.aborted) throw new ModelError('stopped', 'The answer was stopped.')
        if (r.context_full) throw new ModelError('too_long', 'That was too long for the model to read at once.')
        return r.content ?? r.text
      } finally {
        running.delete(req.stop)
        a.signal?.removeEventListener('abort', stop)
      }
    },
    async stop() {
      await Promise.all([...running].map((s) => s().catch(() => undefined)))
    },
    async release() {
      await close()
    },
    async onCpu(next) {
      if (!o.gpu) return
      if (next === cpu) return
      cpu = next
      await this.stop!()
      await close()
    },
  }
}
