// Makes the pages scripts/chat-checks/shared-page.mjs opens, on the database in DATABASE_URL (a test database,
// never the real one), with the server's PUBLIC_URL and FILES_URL: a shared checklist with a costs list
// (shared-page.html), a locked copy of it, and a plain page whose script uses nothing entered. Prints the three
// addresses as the check reads them. Run it again for fresh pages; remove them with --remove <user id>.
import { readFileSync } from 'node:fs'
import { users } from '../../src/db/repo.ts'
import { pages } from '../../src/pages/pages.ts'
import { closeDb, q } from '../../src/db/pool.ts'
import { deleteObject } from '../../src/storage/r2.ts'

if (process.argv[2] === '--remove') {
  const userId = process.argv[3]!
  for (const key of await pages.keys(userId)) await deleteObject(key)
  await q(`DELETE FROM pages WHERE user_id = $1`, [userId])
  await q(`DELETE FROM sessions WHERE user_id = $1`, [userId])
  await q(`DELETE FROM users WHERE id = $1`, [userId])
  await q(`DELETE FROM limits WHERE key LIKE 'pagedata:%'`)
} else {
  const html = readFileSync(new URL('./shared-page.html', import.meta.url), 'utf8')
  const phone = '+15550009301'
  const u = (await users.byPhone(phone)) ?? (await users.create(phone, { agentEmail: 'pagecheck@mail.impulse.you' }))
  const list = await pages.create(u.id, 'Dinner for eight', html, { isPublic: true, madeFor: 'Alex' })
  const locked = await pages.create(u.id, 'Dinner for eight, locked', html, { isPublic: true, madeFor: 'Alex' })
  await pages.update(u.id, locked.id, { dataLocked: true })
  const plain = await pages.create(u.id, 'A week of meals', '<p class="lede">Seven dinners.</p><h2>Monday</h2><p>Soup.</p><script>document.querySelector("h2").title="Monday"</script>', { isPublic: true })
  console.log(`USER=${u.id}\nPAGE_URL=${list.url}\nLOCKED_URL=${locked.url}\nPLAIN_URL=${plain.url}`)
}
await closeDb()
