// Voice notes that arrived before their sound was kept (2026-12-02): the row holds only the provider's own
// reference (WhatsApp's "wa-media:<id>"), which stops working after about 30 days. This fetches each one
// while the provider still has it and keeps it as new notes are kept. Run once after deploying; running it
// again does nothing for notes already kept.
import { and, eq, sql } from 'drizzle-orm'
import { orm } from '../db/pool.ts'
import * as t from '../db/schema.ts'
import { channels } from './channels.ts'
import { keepSound } from './inbound.ts'
import type { Attachment, Channel } from './types.ts'

type Fetches = Channel & { media?: (ref: string) => Promise<{ data: Uint8Array; mime: string }> }

export async function keepOldNotes(channel: (kind: string) => Channel | undefined = (k) => channels().get(k as never)): Promise<{ found: number; kept: number; gone: number }> {
  const rows = await orm().select({ id: t.messages.id, userId: t.messages.userId, channel: t.messages.channel, meta: t.messages.meta }).from(t.messages)
    .where(and(eq(t.messages.kind, 'voice_note'), eq(t.messages.direction, 'in'), sql`${t.messages.meta}->'audio'->>'url' is not null`, sql`${t.messages.meta}->'audio'->>'url' not like 'r2:%'`))
  let kept = 0
  let gone = 0
  for (const r of rows) {
    const audio = (r.meta as { audio: Attachment }).audio
    try {
      if (!r.userId) throw new Error('no owner')
      const ch = channel(r.channel) as Fetches | undefined
      if (!ch?.media) throw new Error(`no way to fetch from ${r.channel}`)
      const got = await ch.media(audio.url)
      const now = await keepSound(r.userId, { data: got.data, mime: got.mime || audio.mime }, audio)
      if (now.url === audio.url) throw new Error('could not be stored')
      await orm().update(t.messages).set({ meta: sql`jsonb_set(${t.messages.meta}, '{audio}', ${JSON.stringify(now)}::jsonb)` }).where(eq(t.messages.id, r.id))
      kept++
    } catch (err) {
      gone++
      console.warn(`[keep] voice note ${r.id.slice(0, 8)} on ${r.channel}:`, String(err).slice(0, 160))
    }
  }
  return { found: rows.length, kept, gone }
}
