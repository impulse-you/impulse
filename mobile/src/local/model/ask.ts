// Answers in a fixed shape. The runtime holds the model to the schema while it writes, and the answer is checked
// against the same schema here, so a runtime that does not (or a stand-in) cannot slip a wrong shape past the code
// that acts on it. One stray answer is asked for again; a second is given up as confused.
import { ModelError, type Ask, type LocalModel, type Schema } from './types'

type S = Record<string, unknown>

/** The value in the schema's shape, or undefined. Strings over their length are cut to it. */
export function check(v: unknown, schema: Schema): unknown {
  const s = schema as S
  const t = s.type
  if (Array.isArray(s.enum)) return (s.enum as unknown[]).includes(v) ? v : undefined
  if (t === 'string') {
    if (typeof v !== 'string') return undefined
    return typeof s.maxLength === 'number' ? v.slice(0, s.maxLength) : v
  }
  if (t === 'integer') return typeof v === 'number' && Number.isInteger(v) ? v : undefined
  if (t === 'number') return typeof v === 'number' && Number.isFinite(v) ? v : undefined
  if (t === 'boolean') return typeof v === 'boolean' ? v : undefined
  if (t === 'array') {
    if (!Array.isArray(v)) return undefined
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) return undefined
    const items = (s.items ?? {}) as Schema
    const out: unknown[] = []
    for (const x of v) {
      const y = check(x, items)
      if (y === undefined) return undefined
      out.push(y)
    }
    return out
  }
  if (t === 'object') {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
    const props = (s.properties ?? {}) as Record<string, Schema>
    const o = v as S
    if (s.additionalProperties === false && Object.keys(o).some((k) => !(k in props))) return undefined
    for (const k of (s.required as string[] | undefined) ?? []) if (o[k] === undefined || o[k] === null) return undefined
    const out: S = {}
    for (const [k, p] of Object.entries(props)) {
      if (o[k] === undefined || o[k] === null) continue
      const y = check(o[k], p)
      if (y === undefined) return undefined
      out[k] = y
    }
    return out
  }
  return v
}

/** The first JSON object in what a model wrote: bare, in a code fence, or with words around it. */
export function readJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(t)
  } catch {
    /* look for the object inside */
  }
  const start = t.indexOf('{')
  if (start < 0) return undefined
  let depth = 0
  let quoted = false
  for (let i = start; i < t.length; i++) {
    const ch = t[i]
    if (quoted) {
      if (ch === '\\') i++
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === '{') depth++
    else if (ch === '}' && --depth === 0) {
      try {
        return JSON.parse(t.slice(start, i + 1))
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

/** Asks for an answer in `a.schema`'s shape, checked. Throws ModelError 'confused' after two stray answers. */
export async function askJson<T = Record<string, unknown>>(model: LocalModel, a: Ask & { schema: Schema }): Promise<T> {
  const first = check(readJson(await model.ask(a)), a.schema)
  if (first !== undefined) return first as T
  const again = check(readJson(await model.ask({ ...a, prompt: `${a.prompt}\n\nAnswer with only the JSON, in the shape asked for.` })), a.schema)
  if (again !== undefined) return again as T
  throw new ModelError('confused', 'The model did not answer in the shape asked for.')
}
