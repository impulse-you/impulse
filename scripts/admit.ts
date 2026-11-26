// Lets people in from the waitlist: by phone number, or the next N in line.
// Usage: node --env-file=.env scripts/admit.ts +15551234567 | --next 10
import { admit, admitNext } from '../src/web/admit.ts'
import { users } from '../src/db/repo.ts'
import { closeDb } from '../src/db/pool.ts'

const args = process.argv.slice(2)
if (args[0] === '--next') console.log(`admitted ${await admitNext(Number(args[1] ?? 1))}`)
else for (const phone of args) {
  const u = await users.byPhone(phone)
  console.log(phone, u ? ((await admit(u.id)) ? 'admitted' : `already ${u.status}`) : 'no such account')
}
await closeDb()
