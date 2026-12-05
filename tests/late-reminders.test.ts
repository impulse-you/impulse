// A reminder that fires late (a backlog, a copy that was down) is not presented as on time.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { closeDb } from '../src/db/pool.ts'
import { events, schedules, users } from '../src/db/repo.ts'
import { describeEvent } from '../src/agent/context.ts'
import { fireSchedules } from '../src/worker.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
beforeEach(async () => {
  if (hasDb) await wipe()
})
after(async () => {
  if (hasDb) await closeDb()
})

test('a reminder that fires late carries when it was due, and the agent is told to say it is late', opts, async () => {
  const u = await users.create('+12025550190', { status: 'active', agentEmail: 'late0190@mail.impulse.you' })
  const now = Date.now()
  await schedules.add({ userId: u.id, kind: 'reminder', title: 'Train', cron: null, nextRunAt: new Date(now - 2 * 3600_000), instructions: 'Tell them their train leaves at 9' })
  await schedules.add({ userId: u.id, kind: 'reminder', title: 'Tea', cron: null, nextRunAt: new Date(now - 60_000), instructions: 'Tell them the tea is ready' })
  assert.equal(await fireSchedules(new Date(now)), 2)
  const evs = await events.take(u.id)
  const train = evs.find((e) => (e.payload as { title: string }).title === 'Train')!
  const tea = evs.find((e) => (e.payload as { title: string }).title === 'Tea')!
  assert.equal((train.payload as { dueAt: string }).dueAt, new Date(now - 2 * 3600_000).toISOString())
  assert.match(describeEvent(train, 'UTC'), /Scheduled reminder "Train" is due .* This comes late: it was due 2 hours ago\. If you tell them about it, say so in a few words \("Sorry, this is late"\)/)
  assert.doesNotMatch(describeEvent(tea, 'UTC'), /late/, 'a minute behind is on time')
})
