// A person's time zone is stored under the name the database knows. An older name ("Asia/Calcutta", which
// browsers still report) was unknown to it, and "is it daytime for them" was then judged by UTC: in India
// unprompted messages went out from 14:30 to 02:30 and never in the morning.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb, q } from '../src/db/pool.ts'
import { quietUsers, unknownZones, users } from '../src/db/repo.ts'
import { ALIASES, canonicalZone } from '../src/zones.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

test('older zone names become the current ones; a name that is no zone is refused', () => {
  assert.equal(canonicalZone('Asia/Calcutta'), 'Asia/Kolkata')
  assert.equal(canonicalZone('Europe/Kiev'), 'Europe/Kyiv')
  assert.equal(canonicalZone('US/Pacific'), 'America/Los_Angeles')
  assert.equal(canonicalZone(' Asia/Kolkata '), 'Asia/Kolkata')
  assert.equal(canonicalZone('Europe/London'), 'Europe/London')
  assert.equal(canonicalZone('Mars/Olympus'), undefined)
  assert.equal(canonicalZone(''), undefined)
  assert.equal(canonicalZone(null), undefined)
  // Every alias leads to a zone JavaScript knows, and none leads to another alias.
  for (const [alias, target] of Object.entries(ALIASES)) {
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en-US', { timeZone: target }), `${alias} -> ${target}`)
    assert.equal(ALIASES[target], undefined, `${target} is itself an alias`)
  }
})

test('a zone is stored under its current name, on sign-up and on every change', opts, async () => {
  const u = await users.create('+919800000901', { country: 'IN', timeZone: 'Asia/Calcutta', status: 'active', agentEmail: 'zn1@mail.impulse.you' })
  assert.equal(u.timeZone, 'Asia/Kolkata')
  await users.update(u.id, { timeZone: 'Europe/Kiev' })
  assert.equal((await users.byId(u.id))!.timeZone, 'Europe/Kyiv')
  // Something that is no zone leaves the stored one alone, and the rest of the change still happens.
  await users.update(u.id, { timeZone: 'Mars/Olympus', name: 'Asha' })
  const now = (await users.byId(u.id))!
  assert.deepEqual([now.timeZone, now.name], ['Europe/Kyiv', 'Asha'])
  await users.update(u.id, { timeZone: 'not a zone' })
  assert.equal((await users.byId(u.id))!.timeZone, 'Europe/Kyiv')
})

test('daytime is the person\'s own: India is checked in its morning and left alone at its night', opts, async () => {
  const u = await users.create('+919800000902', { country: 'IN', timeZone: 'Asia/Calcutta', status: 'active', agentEmail: 'zn2@mail.impulse.you' })
  const long = new Date('2026-11-01T00:00:00Z')
  await q(`UPDATE users SET last_user_msg_at = $1 WHERE id = $2`, [long, u.id])
  const before = new Date('2026-11-29T00:00:00Z')
  // 23:00 in India (17:30 UTC, which the UTC fallback counted as daytime): left alone.
  assert.deepEqual(await quietUsers(before, new Date('2026-11-30T17:30:00Z')), [])
  // The test's clock goes back to that morning: the 09:00 the pass set for the next day is forgotten.
  await q(`UPDATE users SET next_initiative_at = 'epoch'`)
  // 09:30 in India (04:00 UTC, which the UTC fallback counted as night): checked.
  assert.deepEqual((await quietUsers(before, new Date('2026-11-30T04:00:00Z'))).map((x) => x.id), [u.id])
})

test('a stored zone the database does not know is reported, not silently treated as UTC', opts, async () => {
  const u = await users.create('+919800000903', { country: 'IN', timeZone: 'Asia/Kolkata', status: 'active', agentEmail: 'zn3@mail.impulse.you' })
  assert.deepEqual(await unknownZones(), [])
  await q(`UPDATE users SET time_zone = 'Mars/Olympus' WHERE id = $1`, [u.id])
  assert.deepEqual(await unknownZones(), [{ id: u.id, timeZone: 'Mars/Olympus' }])
})
