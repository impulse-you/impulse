// The reader for uploaded zips (src/import/zip.ts): it reads what a real zip holds, and refuses what could hurt
// the server or be half understood, whatever the file claims.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BadZip, listZip, readEntry } from '../src/import/zip.ts'
import { makeZip, readerOf } from './helpers/zipmake.ts'

const read = async (zip: Buffer, name: string, max = 1024 * 1024) => {
  const entries = await listZip(zip.length, readerOf(zip))
  const e = entries.find((x) => x.name === name)!
  return (await readEntry(e, zip.length, readerOf(zip), max)).toString()
}
const refused = (p: Promise<unknown>, why: RegExp) => assert.rejects(p, (e: Error) => e instanceof BadZip && why.test(e.message))

test('reads stored and deflated entries, with a comment after the end record', async () => {
  const zip = makeZip([{ name: 'README.md', data: '# Hello' }, { name: 'a/b.txt', data: 'plain', method: 0 }], { comment: 'made by hand' })
  const names = (await listZip(zip.length, readerOf(zip))).map((e) => e.name)
  assert.deepEqual(names, ['README.md', 'a/b.txt'])
  assert.equal(await read(zip, 'README.md'), '# Hello')
  assert.equal(await read(zip, 'a/b.txt'), 'plain')
})

test('a name like a path is only a name: it is listed as written and never resolved', async () => {
  const zip = makeZip([{ name: '../../etc/passwd', data: 'x' }])
  assert.deepEqual((await listZip(zip.length, readerOf(zip))).map((e) => e.name), ['../../etc/passwd'])
})

test('a zip bomb is stopped at the cap, whatever size it claims', async () => {
  const zip = makeZip([{ name: 'big.md', data: Buffer.alloc(5 * 1024 * 1024, 'a'), claimSize: 10 }])
  await refused(read(zip, 'big.md', 64 * 1024), /too big/)
})

test('a stored entry past the cap is refused unread', async () => {
  const zip = makeZip([{ name: 'big.md', data: Buffer.alloc(200_000, 'a'), method: 0 }])
  await refused(read(zip, 'big.md', 1000), /too big/)
})

test('encrypted entries and unknown methods are refused', async () => {
  const zip = makeZip([{ name: 'secret.md', data: 'x', encrypted: true }, { name: 'odd.md', data: 'x', method: 0 }])
  const entries = await listZip(zip.length, readerOf(zip))
  await refused(readEntry(entries[0]!, zip.length, readerOf(zip), 1000), /encrypted/)
  await refused(readEntry({ ...entries[1]!, method: 14 }, zip.length, readerOf(zip), 1000), /method 14/)
})

test('a file that is not a zip, a cut-off zip and a zip64 are refused', async () => {
  const text = Buffer.from('this is not a zip file at all, just some words to fill it up')
  await refused(listZip(text.length, readerOf(text)), /not a zip/)
  await refused(listZip(5, readerOf(Buffer.alloc(5))), /not a zip/)
  const zip = makeZip([{ name: 'README.md', data: '# Hello' }])
  // The end record survives but the directory it points to is gone.
  const cut = Buffer.concat([zip.subarray(0, 10), zip.subarray(zip.length - 22)])
  await refused(listZip(cut.length, readerOf(cut)), /central directory/)
  const z64 = Buffer.from(zip)
  z64.writeUInt32LE(0xffffffff, z64.length - 22 + 16)
  await refused(listZip(z64.length, readerOf(z64)), /zip64/)
})

test('too many entries are refused before the directory is read', async () => {
  const zip = makeZip(Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, data: 'x' })))
  await refused(listZip(zip.length, readerOf(zip), { entries: 3 }), /too many/)
})

test('an entry whose data runs past the end of the file is refused', async () => {
  const zip = makeZip([{ name: 'README.md', data: '# Hello there' }])
  const entries = await listZip(zip.length, readerOf(zip))
  await refused(readEntry({ ...entries[0]!, compressed: 10_000 }, zip.length, readerOf(zip), 1_000_000), /ended early|bad entry/)
  await refused(readEntry({ ...entries[0]!, offset: zip.length + 5 }, zip.length, readerOf(zip), 1000), /bad entry/)
})
