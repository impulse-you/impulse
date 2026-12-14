// A file written to a fresh folder of the computer's temporary space, for a test that reads one as the phone would.
// The app's types know nothing of Node, so its modules are required with only the shapes used here.
export function tempFile(name: string, bytes: Uint8Array | string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as { mkdtempSync(p: string): string; writeFileSync(p: string, b: Uint8Array | string): void }
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as { tmpdir(): string }
  const file = `${fs.mkdtempSync(`${os.tmpdir()}/impulse-`)}/${name}`
  fs.writeFileSync(file, bytes)
  return file
}
