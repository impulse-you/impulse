import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lateLine } from './late.ts'

test('a set time acted on late says how late, and one a few minutes behind is on time', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms)
  assert.equal(lateLine(ago(4 * 60_000), now), '')
  assert.equal(lateLine(undefined, now), '', 'nothing said when the due time is not known')
  assert.equal(lateLine('not a time', now), '')
  assert.match(lateLine(ago(20 * 60_000), now), /^ This comes late: it was due 20 minutes ago\. If you tell them about it, say so in a few words \("Sorry, this is late"\)/)
  assert.match(lateLine(ago(3 * 3600_000).toISOString(), now), /due 3 hours ago/)
  assert.match(lateLine(ago(3 * 86400_000), now), /due 3 days ago/)
})
