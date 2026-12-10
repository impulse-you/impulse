// Location (R9.7): places the person shares (a location sent on WhatsApp,
// Telegram or in the Impulse app, a live location on Telegram, and on an
// iPhone the arrive and leave automation from the /shortcut page), questions
// about where they've been ("where did I park?"), and arrive/leave triggers on
// places, checked on every location that arrives.
import { and, desc, eq } from "drizzle-orm"
import { orm } from '../db/pool.ts'
import { messages, schedules } from '../db/schema.ts'
import { events, type User } from '../db/repo.ts'
import type { Tool } from '../agent/claude.ts'
import { config } from '../config.ts'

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
  /** Asked for one time ("let her know when I get home tonight"): it stops when it has fired. */
  once?: boolean
}

/**
 * How far from a watched place an iPhone's own "arrived" or "left" still means that place. The phone fires at the
 * edge of a circle of its own size, often wider than the watch's, and the reading it sends is taken there.
 */
const DECLARED_NEAR_M = 500

/**
 * Called for each location that arrives: fires arrive/leave watches. Two readings either side of a watch's circle
 * are a crossing. An iPhone automation that says it has just arrived or left (`move`) is a crossing by itself at the
 * place it is at: there may be no reading from before it (an automation only on leaving home), and the last one
 * may be days old.
 */
export async function onLocation(userId: string, at: { lat: number; lon: number }, move?: 'arrive' | 'leave' | 'update') {
  const watches = await orm().select().from(schedules).where(and(eq(schedules.userId, userId), eq(schedules.kind, 'place'), eq(schedules.active, true)))
  for (const w of watches) {
    const p = w.payload as PlaceWatch
    const d = metres(p, at)
    const declared = (move === 'arrive' || move === 'leave') && d <= Math.max(p.radius, DECLARED_NEAR_M) ? move : undefined
    const inside = declared ? declared === 'arrive' : d <= p.radius
    const was = p.inside
    const crossed = declared ? declared === p.on : was !== undefined && was !== inside && ((p.on === 'arrive' && inside) || (p.on === 'leave' && !inside))
    // A one-time watch is stopped as it fires, in one statement, and fires only for the reading that stopped it:
    // the phone's own "arrived" and a live location often come in the same moment, and the person it is for
    // must be told once.
    const mine = crossed && p.once ? (await orm().update(schedules).set({ active: false, lastRunAt: new Date() }).where(and(eq(schedules.id, w.id), eq(schedules.active, true))).returning({ id: schedules.id })).length > 0 : crossed
    if (mine) await events.add(userId, 'timer', { scheduleId: w.id, kind: 'place', title: w.title, instructions: p.instructions })
    if (was !== inside) await orm().update(schedules).set({ payload: { ...p, inside } }).where(eq(schedules.id, w.id))
  }
}

/**
 * How a location reaches Impulse from each app, for the agent to tell the person. Only what the adapters read:
 * WhatsApp passes on a location they send; Telegram that and a live location as it moves; on an iPhone, Messages
 * passes on what the arrive and leave automation sends (a pin from Messages itself may not come through).
 */
const SHARE_HOW = () => `How to send one: on WhatsApp or Telegram, the attach button, then Location (on Telegram a live location keeps it up to date while it lasts). On an iPhone, the arrive and leave automation at ${config.publicUrl.replace(/\/$/, '')}/shortcut sends where they are by itself whenever they arrive at or leave a place, which is what makes arrive and leave reminders and "where did I park" work there. In the Impulse app, Location in the attach menu.`

export function placeTools(u: User): Tool[] {
  return [
    {
      name: 'location_history',
      description: 'Places the person shared with you recently (with times), to answer "where did I park?" or "where was that café?".',
      input_schema: { type: 'object', properties: { limit: { type: 'number' } }, additionalProperties: false },
      async run(i) {
        const rows = await orm().select({ meta: messages.meta, at: messages.createdAt }).from(messages).where(and(eq(messages.userId, u.id), eq(messages.kind, 'location'))).orderBy(desc(messages.createdAt)).limit(Math.min(20, Number(i.limit ?? 5)))
        return rows.length ? rows.map((r) => { const m = r.meta as { lat: number; lon: number; label?: string }; return `${r.at.toLocaleString('en-GB', { timeZone: u.timeZone })}: ${m.label ? `${m.label} ` : ''}https://maps.google.com/?q=${m.lat},${m.lon}` }).join('\n') : `They have not shared a location yet. ${SHARE_HOW()}`
      },
    },
    {
      name: 'watch_place',
      description: 'Do something when the person arrives at or leaves a place (from the locations they share): "when I get to the office, remind me to call Raj". Give coordinates (look them up), a radius in metres, and what to do. Set once for something asked for one time ("let Dipali know once I reach home"): it then fires the next time only and stops. Without it the watch fires every time.',
      input_schema: { type: 'object', properties: { name: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'number' }, on: { type: 'string', enum: ['arrive', 'leave'] }, once: { type: 'boolean' }, instructions: { type: 'string' } }, required: ['name', 'lat', 'lon', 'on', 'instructions'], additionalProperties: false },
      async run(i) {
        const [w] = await orm().insert(schedules).values({ userId: u.id, kind: 'place', title: String(i.name), payload: { lat: Number(i.lat), lon: Number(i.lon), radius: Number(i.radius_m ?? 150), on: i.on, instructions: String(i.instructions), ...(i.once === true ? { once: true } : {}) } }).returning({ id: schedules.id })
        return `Watching ${i.name} (id ${w!.id})${i.once === true ? ', once' : ''}. It fires from the locations that reach you, so it fires on its own only while their phone sends them. ${SHARE_HOW()}`
      },
    },
  ]
}

