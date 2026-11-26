// Live check of read_attachment on a real private computer: a PowerPoint, a
// spreadsheet and a photo go in; text and a picture come out.
// Usage: node --env-file=.env scripts/attachment-check.ts <dir with deck.pptx, book.xlsx>   (a few cents)
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { deleteObject, putObject } from '../src/storage/r2.ts'
import { fileTools } from '../src/media/files.ts'
import { e2b } from '../src/computer/machines.ts'

const dir = process.argv[2]!
const user = `check-${randomUUID().slice(0, 8)}`
const tool = fileTools(user)[0]!
const keys: string[] = []
let ok = true
const put = async (name: string, data: Uint8Array, mime: string) => {
  const key = `inbound/${user}/${randomUUID()}.${name.split('.').pop()}`
  await putObject(key, data, mime)
  keys.push(key)
  return `r2:${key}`
}
let box: unknown
try {
  const sbx = await e2b().ensure(user, 'computer')
  box = sbx
  const has = (await sbx.commands.run('command -v soffice >/dev/null && echo soffice-yes || echo soffice-no; convert -list format 2>/dev/null | grep -ci heic || true')) as { stdout: string }
  console.log('computer:', has.stdout.trim().replace(/\n/g, ', heic formats: '))
  for (const [name, mime, want] of [['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', /Revenue up 12%/], ['book.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', /Flights\t18500/]] as const) {
    const out = await tool.run({ id: await put(name, readFileSync(`${dir}/${name}`), mime) })
    const pass = typeof out === 'string' && want.test(out)
    ok &&= pass
    console.log(`${pass ? '✔' : '✖'} ${name}: ${String(out).slice(0, 90).replace(/\n/g, ' | ')}`)
  }
  await sbx.commands.run('convert -size 320x200 xc:skyblue -pointsize 28 -annotate +40+110 "Gate B12" /home/user/p.bmp')
  const bmp = await sbx.files.read('/home/user/p.bmp', { format: 'bytes' })
  const img = (await tool.run({ id: await put('photo.bmp', bmp as Uint8Array, 'image/bmp') })) as unknown as Array<{ type: string; source: { data: string } }>
  const pass = Array.isArray(img) && img[0]?.type === 'image' && img[0].source.data.length > 500
  ok &&= pass
  console.log(`${pass ? '✔' : '✖'} photo.bmp: converted to a JPEG the model can see (${Array.isArray(img) ? img[0]?.source.data.length : 0} base64 chars)`)
} finally {
  for (const k of keys) await deleteObject(k).catch(() => {})
  if (box) await (box as { kill?: () => Promise<unknown> }).kill?.().catch(() => {})
}
process.exit(ok ? 0 : 1)
