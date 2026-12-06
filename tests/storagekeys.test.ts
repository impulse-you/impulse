// Keys in storage and values in the cloud computer's commands. Each test here fails on the code before this fix:
// a key could step out of its folder into someone else's (their saved browser), any key could be sent to a contact,
// and a file's name or a video's link could run a command on the person's computer.
import { hasDb, wipe } from './helpers/testdb.ts'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { closeDb } from '../src/db/pool.ts'
import { identities, users, type User } from '../src/db/repo.ts'
import { accept, requestConnection } from '../src/people/people.ts'
import { allMainTools } from '../src/agent/turn.ts'
import { setChannels } from '../src/gateway/channels.ts'
import { FakeChannel } from '../src/gateway/fake.ts'
import { setMachines } from '../src/computer/machines.ts'
import { deleteObject, getObject, putObject } from '../src/storage/r2.ts'
import { EXPORTS_FOLDER, exportKey, linkable, ownKey, safeKey } from '../src/storage/keys.ts'
import { mediaSignature, mediaUrl, verifyMedia } from '../src/storage/media.ts'
import { carried, fileLink } from '../src/web/chat.ts'
import { PERSON_FOLDERS } from '../src/web/account.ts'
import { keepAttachments } from '../src/gateway/inbound.ts'
import { fileTools } from '../src/media/files.ts'
import { videoTools } from '../src/media/video.ts'
import '../src/routes.ts'

const opts = { skip: hasDb ? false : 'TEST_DATABASE_URL not set' }
const storage = { skip: process.env.R2_ACCOUNT_ID ? false : 'R2 is not configured' }
const kept: string[] = []
before(() => setChannels({ get: (k) => (k === 'whatsapp' ? new FakeChannel('whatsapp') : undefined) }))
beforeEach(async () => {
  if (hasDb) await wipe()
})
afterEach(async () => {
  setMachines(undefined)
  for (const k of kept.splice(0)) await deleteObject(k).catch(() => {})
})
after(async () => {
  setChannels(undefined)
  if (hasDb) await closeDb()
})

/** A cloud computer that only notes the commands it is given. */
function fakeComputer() {
  const ran: string[] = []
  const sbx = {
    commands: { run: async (cmd: string) => (ran.push(cmd), { stdout: '', stderr: '', exitCode: 0 }) },
    files: { write: async () => {}, read: async () => { throw new Error('nothing there') } },
  }
  setMachines({ ensure: async () => sbx, run: async (_: unknown, cmd: string) => sbx.commands.run(cmd) } as never)
  return ran
}

/** Whether a command, run by a real shell with the programs it names stubbed out, ran anything else: a file "pwned". */
function ranSomethingElse(cmd: string): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'shq-'))
  const stubs = ['convert', 'python3', 'base64', 'mkdir', 'yt-dlp', 'ls', 'cat', 'tail', 'ffprobe', 'ffmpeg', 'rm', 'cd'].map((p) => `${p}(){ :; }`).join('; ')
  try {
    execFileSync('bash', ['-c', `${stubs}; ${cmd}`], { cwd: dir, stdio: 'ignore', timeout: 5000 })
  } catch {
    /* the stubbed programs fail as they like; only "pwned" matters */
  }
  const hit = existsSync(join(dir, 'pwned'))
  rmSync(dir, { recursive: true, force: true })
  return hit
}

let n = 0
async function person(name: string): Promise<User> {
  const phone = `+9198000002${String(++n).padStart(2, '0')}`
  const u = await users.create(phone, { status: 'active', agentEmail: `k${n}${Math.random().toString(36).slice(2, 6)}@mail.impulse.you` })
  await users.update(u.id, { name })
  await identities.upsert(u.id, 'whatsapp', phone)
  return (await users.byId(u.id))!
}

test('storage never reads, writes or deletes a key that steps out of its folder', async () => {
  const asked: string[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => (asked.push(String(input instanceof Request ? input.url : input)), new Response(null, { status: 404 }))) as typeof fetch
  try {
    for (const bad of ['inbound/me/../../profiles/someone.tgz', 'files/me/task/..', 'inbound/me/./x', 'inbound//x', '']) {
      await assert.rejects(getObject(bad), /bad storage key/, `read ${bad}`)
      await assert.rejects(putObject(bad, 'x'), /bad storage key/, `write ${bad}`)
      await assert.rejects(deleteObject(bad), /bad storage key/, `delete ${bad}`)
    }
    assert.equal(asked.length, 0, 'nothing was asked of storage')
    assert.equal(await getObject('inbound/me/fine.txt'), undefined, 'a plain key is still asked for')
    assert.equal(asked.length, 1)
    assert.ok(!asked[0]!.includes('..'))
  } finally {
    globalThis.fetch = real
  }
})

test('a file is sent to a contact only when it is one of the person\'s own', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  const r = await requestConnection(a, b.phone)
  await accept(b, r.connectionId!)
  const send = (await allMainTools(a, { ended: false, sent: 0, origin: 'reply' } as never)).find((t) => t.name === 'send_file_to_contact')!
  for (const key of [`profiles/${b.id}.tgz`, `inbound/${b.id}/x.pdf`, `inbound/${a.id}/../../profiles/${b.id}.tgz`, `shared/${b.id}/${a.id}/x`, 'vault/anything']) {
    await assert.rejects(send.run({ person: 'Vikram', file_key: key }), /not one of their files/, key)
  }
})

test('a person\'s data export is kept in their own folder, and is never sent as one of their files', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  await accept(b, (await requestConnection(a, b.phone)).connectionId!)
  const key = exportKey(a.id, 'exp-1')
  assert.equal(key, `exports/${a.id}/exp-1.zip`)
  assert.ok(safeKey(key))
  // Everything Impulse keeps about them is in it: it leaves only through the code check, never by a signed link or to a contact.
  assert.equal(ownKey(a.id, key), false)
  const tools = await allMainTools(a, { ended: false, sent: 0, origin: 'reply' } as never)
  await assert.rejects(tools.find((t) => t.name === 'send_file_to_contact')!.run({ person: 'Vikram', file_key: key }), /not one of their files/)
  await assert.rejects(tools.find((t) => t.name === 'send_image')!.run({ file_ids: [`r2:${key}`] }), /not one of their files/)
  // And it is erased with the account.
  assert.ok(PERSON_FOLDERS.includes(EXPORTS_FOLDER))
})

test('send_image takes a web address only: a storage key given as the address is refused', opts, async () => {
  const a = await person('Asha Rao')
  const b = await person('Vikram Rao')
  const send = (await allMainTools(a, { ended: false, sent: 0, origin: 'reply' } as never)).find((t) => t.name === 'send_image')!
  // The address was stored on the message unchecked, and a stored "r2:" address is later signed for whoever reads
  // the chat: any key that could be named was readable, another person's saved browser among them.
  for (const url of [`r2:profiles/${b.id}.tgz`, `r2:inbound/${b.id}/x.pdf`, `r2:${exportKey(b.id, 'exp-1')}`, `r2:inbound/${a.id}/mine.png`, 'file:///etc/passwd', 'http://example.com/a.png', 'data:image/png;base64,AAAA']) {
    await assert.rejects(send.run({ url }), /https address/, url)
  }
})

test('a saved browser or an export is never signed, served or carried, whoever asks', () => {
  const b = randomUUID()
  for (const key of [`profiles/${b}.tgz`, exportKey(b, 'exp-1'), 'inbound/x/../../profiles/y.tgz']) {
    assert.equal(linkable(key), false, key)
    assert.throws(() => mediaUrl(key), /cannot be linked/, key)
    assert.equal(verifyMedia(key, mediaSignature(`inbound/${b}/a.png`)), false)
    assert.equal(carried({ url: `r2:${key}`, mime: 'application/gzip' }), undefined, key)
    assert.equal(fileLink({ url: `r2:${key}`, mime: 'application/gzip' })?.url, undefined, key)
  }
  const mine = `inbound/${b}/a.png`
  assert.equal(linkable(mine), true)
  assert.equal(verifyMedia(mine, mediaSignature(mine)), true)
  assert.equal(carried({ url: `r2:${mine}`, mime: 'image/png' })?.url, `r2:${mine}`)
})

test('a sent file\'s name cannot run a command on the person\'s computer', storage, async () => {
  const userId = randomUUID()
  const key = `inbound/${userId}/${randomUUID()}.x';touch pwned;'`
  kept.push(key)
  await putObject(key, new Uint8Array([137, 80, 78, 71]), 'image/png')
  const ran = fakeComputer()
  const read = fileTools(userId).find((t) => t.name === 'read_attachment')!
  await read.run({ id: `r2:${key}` }).catch(() => {})
  assert.ok(ran.some((c) => c.startsWith('convert ')), 'the picture was opened')
  for (const cmd of ran) assert.equal(ranSomethingElse(cmd), false, cmd)
})

test('a video\'s link cannot run a command on the person\'s computer', async () => {
  const ran = fakeComputer()
  const watch = videoTools(randomUUID()).find((t) => t.name === 'watch_video')!
  await watch.run({ source: "https://video.example/a'$(touch pwned)'`touch pwned`" }).catch(() => {})
  assert.ok(ran.some((c) => c.includes('yt-dlp --no-playlist')), 'the download was asked for')
  for (const cmd of ran) assert.equal(ranSomethingElse(cmd), false, cmd)
})

test('a kept attachment gets an extension of letters and digits only', storage, async () => {
  const userId = randomUUID()
  const media = async () => ({ data: new Uint8Array([1, 2, 3]), mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  const deps = { channel: () => ({ media }) } as never
  const got = await keepAttachments(userId, [
    { url: 'wa:1', mime: 'application/octet-stream', name: "a.x';touch pwned;'" },
    { url: 'wa:2', mime: 'application/octet-stream', name: 'Report.DOCX' },
    { url: 'wa:3', mime: 'application/octet-stream', name: 'no extension' },
  ] as never, deps, 'whatsapp')
  for (const g of got) kept.push(g.url.slice(3))
  assert.equal(got.length, 3)
  assert.match(got[0]!.url, /^r2:inbound\/[0-9a-f-]+\/[0-9a-f-]+\.bin$/)
  assert.match(got[1]!.url, /\.docx$/)
  assert.match(got[2]!.url, /\.bin$/)
})
