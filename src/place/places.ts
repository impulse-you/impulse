// Location (R9.7): places the person shares (an iMessage or WhatsApp
// location pin), questions about where they've been ("where did I park?"),
// and arrive/leave triggers on places, checked on every shared location.
import { and, desc, eq } from "drizzle-orm"
import { orm } from '../db/pool.ts'
import { messages, schedules } from '../db/schema.ts'
import { events, type User } from '../db/repo.ts'
import type { Tool } from '../agent/claude.ts'

export function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371e3
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLon = toRad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

interface PlaceWatch {
  lat: number
  lon: number
  radius: number
  on: 'arrive' | 'leave'
  instructions: string
  inside?: boolean
}

/** Called for each location the person shares: fires arrive/leave watches. */
export async function onLocation(userId: string, at: { lat: number; lon: number }) {
  const watches = await orm().select().from(schedules).where(and(eq(schedules.userId, userId), eq(schedules.kind, 'place'), eq(schedules.active, true)))
  for (const w of watches) {
    const p = w.payload as PlaceWatch
    const inside = metres(p, at) <= p.radius
    const was = p.inside
    if (was !== undefined && was !== inside && ((p.on === 'arrive' && inside) || (p.on === 'leave' && !inside))) {
      await events.add(userId, 'timer', { scheduleId: w.id, kind: 'place', title: w.title, instructions: p.instructions })
    }
    if (was !== inside) await orm().update(schedules).set({ payload: { ...p, inside } }).where(eq(schedules.id, w.id))
  }
}

export function placeTools(u: User): Tool[] {
  return [
    {
      name: 'location_history',
      description: 'Places the person shared with you recently (with times), to answer "where did I park?" or "where was that café?".',
      input_schema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
      async run(i) {
        const rows = await orm().select({ meta: messages.meta, at: messages.createdAt }).from(messages).where(and(eq(messages.userId, u.id), eq(messages.kind, 'location'))).orderBy(desc(messages.createdAt)).limit(Math.min(20, Number(i.limit ?? 5)))
        return rows.length ? rows.map((r) => { const m = r.meta as { lat: number; lon: number }; return `${r.at.toLocaleString('en-GB', { timeZone: u.timeZone })}: https://maps.google.com/?q=${m.lat},${m.lon}` }).join('\n') : 'They have not shared a location yet. Ask them to share it (in Messages or WhatsApp: + → Location).'
      },
    },
    {
      name: 'watch_place',
      description: 'Do something when the person arrives at or leaves a place (from the locations they share): "when I get to the office, remind me to call Raj". Give coordinates (look them up), a radius in metres, and what to do.',
      input_schema: { type: 'object', properties: { name: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'number' }, on: { type: 'string', enum: ['arrive', 'leave'] }, instructions: { type: 'string' } }, required: ['name', 'lat', 'lon', 'on', 'instructions'], additionalProperties: false },
      async run(i) {
        const [w] = await orm().insert(schedules).values({ userId: u.id, kind: 'place', title: String(i.name), payload: { lat: Number(i.lat), lon: Number(i.lon), radius: Number(i.radius_m ?? 150), on: i.on, instructions: String(i.instructions) } }).returning({ id: schedules.id })
        return `Watching ${i.name} (id ${w!.id}). It works from the locations they share, so ask them to share live location if they want it to fire on its own.`
      },
    },
  ]
}

