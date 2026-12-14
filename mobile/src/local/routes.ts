// The answers the app's screens ask for, made on the phone. The screens were written for Impulse's server and call it
// through api() (lib/api.ts) by path; each path they still use is answered here in the same shape, so the chat, the
// tasks, search, connectors, trusted people and settings draw as they did. A path this app does not have answers 404
// with one line a person can read.
import type { ChatFile } from '@shared/chat'
import type { Me } from '@shared/me'
import { emitLive } from '@/lib/live'
import { messages, notes, profile, questions, tasks, topics, turns } from './db/repo'
import { kickChat } from './engine/turn'
import { answer as answerYes } from './rules/gate'
import { kickWork } from './work/runner'

export interface Answer { status: number; body: unknown; etag?: string }
type Handler = (req: { query: URLSearchParams; body: Record<string, unknown>; params: string[]; ifNoneMatch?: string | undefined }) => Promise<Answer>

const ok = (body: unknown): Answer => ({ status: 200, body })
const notFound = (error = 'That is not available on this phone.'): Answer => ({ status: 404, body: { error } })

/** The person, in the server's shape (shared/me.ts). */
export async function meOf(): Promise<Me> {
  const p = (await profile.get())!
  return {
    user: {
      id: 'me',
      phone: p.phone ?? '',
      name: p.name,
      email: p.email,
      status: 'active',
      agentEmail: null,
      timeZone: p.timeZone,
      country: null,
      homeChannel: 'app',
      chatted: true,
      appInstalled: true,
      trainingOptIn: false,
      connectionsOn: p.trustedOn,
      autopayLimit: 0,
      currency: null,
    },
    channels: [],
    numbers: {},
  }
}

const routes: Array<{ method: string; path: RegExp; handle: Handler }> = []
/** Adds a path. Parts of the app that answer their own paths (connectors, people, export) add them as they load. */
export function route(method: 'GET' | 'POST', path: RegExp, handle: Handler) {
  routes.push({ method, path, handle })
}

route('GET', /^\/me$/, async () => ok(await meOf()))
route('POST', /^\/me$/, async ({ body }) => {
  if (typeof body.name === 'string' && body.name.trim()) await profile.set({ name: body.name.trim().slice(0, 80) })
  if (typeof body.phone === 'string') await profile.set({ phone: body.phone.trim().slice(0, 30) || null })
  if (typeof body.email === 'string') await profile.set({ email: body.email.trim().slice(0, 120) || null })
  if (typeof body.connectionsOn === 'boolean') await profile.set({ trustedOn: body.connectionsOn })
  return ok(await meOf())
})
route('POST', /^\/me\/delete-imported$/, async () => ok({ removed: await notes.forgetImported() }))
route('GET', /^\/contacts$/, async () => {
  // Contacts are read on the phone when asked, never kept: "connected" is whether the phone lets Impulse read them.
  const { getPermissionsAsync } = await import('expo-contacts')
  return ok({ connected: (await getPermissionsAsync()).granted, total: 0, people: [] })
})
route('GET', /^\/config$/, async () => ok({ turnstileSiteKey: null, country: null, siteUrl: 'https://impulse.you', filesUrl: null, numbers: {} }))
route('GET', /^\/version$/, async () => ok({}))

route('GET', /^\/chat$/, async ({ query, ifNoneMatch }) => {
  const before = query.get('before') ?? undefined
  const topic = query.get('topic') ?? undefined
  const version = await messages.version()
  const busy = await turns.busy()
  const etag = `"${version}:${busy ? 1 : 0}"`
  if (!before && ifNoneMatch === etag) return { status: 304, body: {}, etag }
  const page = await messages.page({ topic, before })
  return { status: 200, body: { ...page, busy }, etag }
})

route('POST', /^\/chat\/send$/, async ({ body }) => {
  const cid = typeof body.id === 'string' ? body.id : undefined
  const text = typeof body.text === 'string' ? body.text.slice(0, 8000) : ''
  // A file the screen kept on the phone (lib/upload.ts) is named by its key, which is its address here.
  const files = Array.isArray(body.files) ? (body.files as Array<ChatFile & { key?: string }>).map(({ key, ...f }) => ({ ...f, url: key ?? f.url })) : undefined
  const voice = body.voice as { key?: string; mime?: string; waveform?: number[]; seconds?: number } | undefined
  const audio: ChatFile | undefined = voice?.key ? { url: voice.key, mime: voice.mime ?? 'audio/mp4', name: voice.mime === 'audio/wav' ? 'voice.wav' : 'voice.m4a', ...(voice.waveform ? { waveform: voice.waveform } : {}), ...(voice.seconds ? { seconds: voice.seconds } : {}) } : undefined
  if (!text.trim() && !files?.length && !audio) return { status: 400, body: { error: 'There is nothing to send.' } }
  let topicId = typeof body.topic === 'string' ? body.topic : null
  if (!topicId && typeof body.startTopic === 'string') topicId = await topics.on(body.startTopic)
  await messages.add({ cid, sender: 'me', kind: audio ? 'voice' : 'text', text, files, audio, topicId })
  emitLive({ t: 'thread', id: 'impulse' })
  void kickChat()
  return ok(topicId && typeof body.startTopic === 'string' ? { topic: topicId } : {})
})
route('POST', /^\/chat\/away$/, async () => ok({}))
route('POST', /^\/chat\/react$/, async ({ body }) => {
  if (typeof body.id === 'string') await messages.react(body.id, typeof body.emoji === 'string' ? body.emoji : '', 'me')
  return ok({})
})
route('GET', /^\/chats$/, async () => ok({ chats: [] }))
route('GET', /^\/chat\/search$/, async ({ query }) => {
  const q = (query.get('q') ?? '').trim()
  const hits = q.length < 2 ? [] : await messages.search(q)
  return ok({ items: hits.map((h) => ({ ...h, thread: 'impulse', chat: 'Impulse' })) })
})
route('GET', /^\/topics$/, async () => ok({ topics: await topics.list() }))
route('GET', /^\/pages$/, async () => ok({ items: [], more: false }))

route('GET', /^\/tasks$/, async () => ok({ items: (await tasks.list()).map(tasks.row) }))
route('GET', /^\/tasks\/([\w-]+)$/, async ({ params }) => {
  const t = await tasks.byId(params[0]!)
  return t ? ok(tasks.view(t)) : notFound('That task is not on this phone.')
})
route('POST', /^\/tasks\/([\w-]+)$/, async ({ params, body }) => {
  const id = params[0]!
  const t = await tasks.byId(id)
  if (!t) return notFound('That task is not on this phone.')
  if (body.action === 'start' && t.status === 'suggested') await tasks.set(id, { status: 'running' })
  if (body.action === 'hide' && t.status === 'suggested') await tasks.set(id, { status: 'dismissed' })
  if (body.action === 'done' && (t.status === 'suggested' || t.status === 'waiting_on_user')) await tasks.set(id, { status: 'done', waitingFor: null })
  if (body.action === 'resume' && t.status === 'waiting_on_user') await tasks.set(id, { status: 'running', waitingFor: null })
  void kickWork()
  emitLive({ t: 'list' })
  return ok(tasks.view((await tasks.byId(id))!))
})

route('GET', /^\/questions\/([\w-]+)$/, async ({ params }) => {
  const q = await questions.byId(params[0]!)
  if (!q) return notFound('That question is not on this phone.')
  return ok({ id: q.id, text: q.text, options: q.options, answered: !!q.answeredAt, chose: q.chose })
})
route('POST', /^\/questions\/([\w-]+)$/, async ({ params, body }) => {
  const id = params[0]!
  const pick = typeof body.pick === 'number' ? body.pick : null
  const r = await answerYes(id, pick)
  if (r.said) {
    await messages.add({ sender: 'impulse', text: r.said })
    emitLive({ t: 'thread', id: 'impulse' })
  }
  void kickWork()
  const q = (await questions.byId(id))!
  return ok({ id: q.id, text: q.text, options: q.options, answered: !!q.answeredAt, chose: q.chose })
})

/** Answers one call the way the server would have. */
export async function handle(method: string, path: string, body: unknown, ifNoneMatch?: string): Promise<Answer> {
  const [pathname = '', search = ''] = path.split('?')
  for (const r of routes) {
    if (r.method !== method) continue
    const m = pathname.match(r.path)
    if (!m) continue
    try {
      return await r.handle({ query: new URLSearchParams(search), body: (body && typeof body === 'object' ? body : {}) as Record<string, unknown>, params: m.slice(1).map(decodeURIComponent), ifNoneMatch })
    } catch (e) {
      return { status: 500, body: { error: e instanceof Error ? e.message : 'Something went wrong on this phone.' } }
    }
  }
  return notFound()
}
