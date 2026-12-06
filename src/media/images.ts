// Images (R4.8): make one from a description, or retouch a photo the person
// sent, up to 50 a day each (as Instinct). OpenAI's image model; results
// are stored and sent with send_image.
import { randomUUID } from 'node:crypto'
import { and, count, eq, gte } from 'drizzle-orm'
import { config, need } from '../config.ts'
import { orm } from '../db/pool.ts'
import { spend } from '../db/schema.ts'
import { spend as spendLedger, type User } from '../db/repo.ts'
import { getObject, putObject } from '../storage/r2.ts'
import { localMidnight } from '../agent/usage.ts'
import type { Tool } from '../agent/claude.ts'
import { fetchWith } from '../http.ts'
import { FROM_PHOTO, isOwnPhoto } from '../pages/pages.ts'

export const IMAGE_MODEL = process.env.IMPULSE_IMAGE_MODEL ?? 'gpt-image-2'
export const IMAGES_PER_DAY = 50
const headers = () => ({ authorization: `Bearer ${need('OPENAI_API_KEY')}`, ...(config.openaiProject ? { 'openai-project': config.openaiProject } : {}) })

async function madeToday(u: User): Promise<number> {
  const [r] = await orm().select({ n: count() }).from(spend).where(and(eq(spend.userId, u.id), eq(spend.purpose, 'image'), gte(spend.createdAt, localMidnight(new Date(), u.timeZone))))
  return Number(r?.n ?? 0)
}

async function keep(u: User, b64: string, meta: Record<string, string> = {}): Promise<string> {
  const key = `images/${u.id}/${randomUUID()}.png`
  await putObject(key, Buffer.from(b64, 'base64'), 'image/png', meta)
  // Through the ledger, so the picture counts against the person's allowance and the caps at once.
  await spendLedger.add({ userId: u.id, model: IMAGE_MODEL, purpose: 'image', inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheWrite: 0, usd: 0.04 })
  return key
}

export function imageTools(u: User): Tool[] {
  if (!config.openaiKey) return []
  return [
    {
      name: 'make_image',
      description: `Create an image from a description (a poster, an invitation, a logo idea, an illustration). Returns an id to send with send_image. Limit ${IMAGES_PER_DAY} a day. Never anything sexual, graphic, shocking or mocking, and never a real person shown in a demeaning or sexual way: say no to such a request in one line.`,
      input_schema: { type: 'object', properties: { prompt: { type: 'string' }, size: { type: 'string', enum: ['1024x1024', '1536x1024', '1024x1536'] } }, required: ['prompt'], additionalProperties: false },
      async run(i) {
        if ((await madeToday(u)) >= IMAGES_PER_DAY) return `Today's ${IMAGES_PER_DAY} images are used; more tomorrow.`
        const r = await fetchWith('images', 'https://api.openai.com/v1/images/generations', { method: 'POST', headers: { ...headers(), 'content-type': 'application/json' }, body: JSON.stringify({ model: IMAGE_MODEL, prompt: String(i.prompt), size: String(i.size ?? '1024x1024'), n: 1 }) })
        const d = (await r.json()) as { data?: Array<{ b64_json: string }>; error?: { message: string } }
        if (!r.ok || !d.data?.[0]) throw new Error(`image: ${d.error?.message ?? r.status}`)
        return `Image id: ${await keep(u, d.data[0].b64_json)}`
      },
    },
    {
      name: 'edit_image',
      description: 'Retouch or change a photo the person sent (attachment id r2:inbound/…) or an image you made: remove an object, change the background, fix lighting. Returns a new image id. Never make it sexual, graphic, shocking or mocking, and never change a real person in it in a demeaning or sexual way (undressing, mocking their body or face): say no to that in one line.',
      input_schema: { type: 'object', properties: { image_id: { type: 'string' }, instructions: { type: 'string' } }, required: ['image_id', 'instructions'], additionalProperties: false },
      async run(i) {
        if ((await madeToday(u)) >= IMAGES_PER_DAY) return `Today's ${IMAGES_PER_DAY} images are used; more tomorrow.`
        const key = String(i.image_id).replace(/^r2:/, '')
        if (!key.startsWith(`inbound/${u.id}/`) && !key.startsWith(`images/${u.id}/`)) throw new Error('No such image for this person.')
        const src = await getObject(key)
        if (!src) throw new Error('The image is gone.')
        const form = new FormData()
        form.set('model', IMAGE_MODEL)
        form.set('prompt', String(i.instructions))
        form.set('image', new Blob([Buffer.from(src.data)], { type: src.contentType }), key.split('/').pop())
        const r = await fetchWith('images', 'https://api.openai.com/v1/images/edits', { method: 'POST', headers: headers(), body: form })
        const d = (await r.json()) as { data?: Array<{ b64_json: string }>; error?: { message: string } }
        if (!r.ok || !d.data?.[0]) throw new Error(`image edit: ${d.error?.message ?? r.status}`)
        // A photo of theirs, changed, is still theirs: it is kept off a public page without their yes (pages.ts).
        return `Image id: ${await keep(u, d.data[0].b64_json, await isOwnPhoto(key) ? FROM_PHOTO : {})}`
      },
    },
  ]
}
