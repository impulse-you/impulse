// Live check of watch_video on a computer sandbox: download, frames, transcript.
// Usage: node --env-file=.env scripts/video-check.ts <video url>
import '../tests/helpers/testdb.ts'
import { users } from '../src/db/repo.ts'
import { closeDb, q } from '../src/db/pool.ts'
import { videoTools } from '../src/media/video.ts'

const u = (await users.byPhone('+12025550144')) ?? (await users.create('+12025550144', { status: 'active', agentEmail: 'video1@mail.impulse.you', country: 'US' }))
const t0 = Date.now()
const out = (await videoTools(u.id)[0]!.run({ source: process.argv[2]! })) as unknown as Array<{ type: string; text?: string }>
console.log(`${Date.now() - t0} ms; ${out.filter((b) => b.type === 'image').length} frames`)
console.log(out[0]!.text!.slice(0, 600))
const ids = await q<{ id: string }>(`SELECT id FROM sandboxes WHERE user_id = $1`, [u.id])
const { Sandbox } = await import('e2b')
for (const s of ids) await Sandbox.kill(s.id, { apiKey: process.env.E2B_API_KEY! })
await closeDb()
