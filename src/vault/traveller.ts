// A traveller's profile in the vault (seat, meal, airlines, where they like to stay, and the numbers a booking
// needs): kept from what the person says, so a booking asks for less.
import type { Tool } from '../agent/claude.ts'
import type { User } from '../db/repo.ts'
import { vault } from './vault.ts'

/** The agent saves a travel preference the person told it. Numbers never pass through here: a secure link takes those. */
export function travelTool(user: User): Tool {
  return {
    name: 'save_travel_profile',
    description: 'Save a travel preference the person told you into their travel profile in the vault, which every booking reads: seat (window, aisle, or any when they do not mind, so you never ask again), meal (any when they do not mind), the airlines they prefer, where they like to stay. for is whose profile, when it is not their own (Mum). Never put a number here (loyalty, passport, known traveller): send a secure link (request_secure_link travel) for those.',
    input_schema: {
      type: 'object',
      properties: { seat: { type: 'string' }, meal: { type: 'string' }, airlines: { type: 'string' }, hotel_areas: { type: 'string' }, for: { type: 'string' } },
      additionalProperties: false,
    },
    async run(i) {
      const given = { seat: i.seat, meal: i.meal, airlines: i.airlines, hotel_areas: i.hotel_areas }
      const id = await vault.saveProfile(user.id, 'travel', typeof i.for === 'string' && i.for.trim() ? i.for : 'Me', given)
      if (!id) return 'Nothing to save: give a seat, meal, airlines or where they like to stay.'
      const saved = await vault.get(user.id, id)
      return `Saved to ${saved?.label === 'Me' ? 'their' : `${saved?.label}'s`} travel profile: ${saved?.hint ?? ''}.`
    },
  }
}
