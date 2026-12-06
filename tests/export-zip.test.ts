// The export's zip, read back by readers that share no code with the writer (Info-ZIP's unzip and Python's
// zipfile), so a file that only our own reader could open would fail here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ZipWriter, ZipFull, entryName } from '../src/export/zip.ts'

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), 'impulse-zip-'))
  return { dir, path: join(dir, 'out.zip'), done: () => rm(dir, { recursive: true, force: true }) }
}

/** Every entry and its bytes, as Python's zipfile reads them (it checks each CRC as it reads). */
function pyRead(path: string): Record<string, string> {
  const out = execFileSync('python3', ['-I', '-c', 'import sys, zipfile, json, base64\nz = zipfile.ZipFile(sys.argv[1])\nprint(json.dumps({i.filename: base64.b64encode(z.read(i)).decode() for i in z.infolist()}))', path], { encoding: 'utf8' })
  return Object.fromEntries(Object.entries(JSON.parse(out) as Record<string, string>).map(([k, v]) => [k, Buffer.from(v, 'base64').toString('utf8')]))
}

test('a zip of text and binary entries opens in unzip and in Python, with UTF-8 names and every byte as written', async () => {
  const s = await scratch()
  try {
    const z = await ZipWriter.open(s.path)
    const text = '# Hello\n\nRésumé, 日本語, emoji 🎉\n'.repeat(200)
    const binary = new Uint8Array(70_000).map((_, i) => (i * 7919) % 256)
    assert.equal(await z.add('README.md', text), true)
    assert.equal(await z.add('conversations/attachments/2026-11/image-1a2b3c4d.jpg', binary, { store: true }), true)
    assert.equal(await z.add('files/Café menu/index.html', '<p>Hi</p>'), true)
    assert.equal(await z.add('empty.txt', ''), true)
    const done = await z.close()
    assert.equal(done.entries, 4)
    assert.equal(done.size, (await stat(s.path)).size, 'the size it reports is the file on disk')
    // Info-ZIP tests every entry's CRC.
    const t = execFileSync('unzip', ['-t', s.path], { encoding: 'utf8' })
    assert.match(t, /No errors detected/)
    const read = pyRead(s.path)
    assert.deepEqual(Object.keys(read).sort(), ['README.md', 'conversations/attachments/2026-11/image-1a2b3c4d.jpg', 'empty.txt', 'files/Café menu/index.html'])
    assert.equal(read['README.md'], text)
    assert.equal(read['files/Café menu/index.html'], '<p>Hi</p>')
    const bin = execFileSync('unzip', ['-p', s.path, 'conversations/attachments/2026-11/image-1a2b3c4d.jpg'])
    assert.deepEqual(new Uint8Array(bin), binary)
    // Text is compressed, a picture is stored as it is.
    const list = execFileSync('python3', ['-I', '-c', 'import sys, zipfile\nfor i in zipfile.ZipFile(sys.argv[1]).infolist(): print(i.filename, i.compress_type, i.flag_bits & 0x800)', s.path], { encoding: 'utf8' })
    assert.match(list, /README\.md 8 2048/)
    assert.match(list, /image-1a2b3c4d\.jpg 0 2048/)
  } finally {
    await s.done()
  }
})

test('the caps: an entry that would pass the size or the count is refused, and what was written stays a valid zip', async () => {
  const s = await scratch()
  try {
    const z = await ZipWriter.open(s.path, { maxBytes: 4_000, maxEntries: 3 })
    assert.equal(await z.add('a.bin', new Uint8Array(1_000), { store: true }), true)
    assert.equal(await z.add('b.bin', new Uint8Array(5_000), { store: true }), false, 'past the size cap')
    // Room kept back for what must still go in (the README) is not given to an attachment.
    assert.equal(await z.add('c.bin', new Uint8Array(2_000), { store: true, keep: 1_500 }), false, 'would leave too little for what comes after')
    assert.equal(await z.add('c.bin', new Uint8Array(2_000), { store: true }), true)
    assert.equal(await z.add('d.txt', 'x'), true)
    assert.equal(await z.add('e.txt', 'y'), false, 'past the count cap')
    assert.equal(z.entries, 3)
    const done = await z.close()
    assert.ok(done.size <= 4_000, `within the cap: ${done.size}`)
    assert.deepEqual(Object.keys(pyRead(s.path)).sort(), ['a.bin', 'c.bin', 'd.txt'])
    // A file that must go in and cannot is an error, not a silent gap.
    const y = await ZipWriter.open(join(s.dir, 'y.zip'), { maxBytes: 200 })
    await assert.rejects(y.add('big.txt', 'z'.repeat(10_000), { store: true, must: true }), ZipFull)
    await y.close()
  } finally {
    await s.done()
  }
})

test('entry names: a name that would step out of the folder, start at the root or hold control characters is refused', async () => {
  const s = await scratch()
  try {
    const z = await ZipWriter.open(s.path)
    for (const bad of ['../evil.txt', '/etc/passwd', 'a/../../b', 'a\\b.txt', 'a/\u0000b', 'a//b', '', 'a/./b']) {
      await assert.rejects(z.add(bad, 'x'), /bad entry name/, `refused: ${JSON.stringify(bad)}`)
    }
    await z.add('ok.txt', 'x')
    await z.close()
    assert.deepEqual(Object.keys(pyRead(s.path)), ['ok.txt'])
  } finally {
    await s.done()
  }
})

test('a folder name made from a title is safe and short, and two pages of the same title get two folders', () => {
  const taken = new Set<string>()
  assert.equal(entryName('Goa trip', taken), 'Goa trip')
  assert.equal(entryName('Goa trip', taken), 'Goa trip (2)')
  assert.equal(entryName('goa TRIP', taken), 'goa TRIP (3)', 'names that differ only in case would collide on a Mac or Windows')
  assert.equal(entryName('../../etc/passwd', taken), 'etc-passwd')
  assert.equal(entryName('a/b\\c:d*e?f"g<h>i|j', taken), 'a-b-c-d-e-f-g-h-i-j')
  assert.equal(entryName('\u0000\u001f..', taken), 'Untitled')
  assert.equal(entryName('  .hidden  ', taken), 'hidden')
  assert.equal(entryName('x'.repeat(300), taken).length, 80)
  assert.equal(entryName('CON', taken), 'CON-', 'a name Windows keeps for a device')
})
