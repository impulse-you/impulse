#!/usr/bin/env node
// Runs the app's model on this computer, for Expo Go and development builds: `npm run model` in mobile/.
//
// It fetches two things into ~/.cache/impulse (once), checks each against the checksum pinned in
// src/local/model/file.json, and starts llama.cpp's server with the same Gemma file the phone downloads:
//   - llama.cpp's own release build for this computer (Linux x64 or a Mac with Apple silicon);
//   - the model file (the smaller one unless --large is given).
// Then point the app at it: EXPO_PUBLIC_DEV_MODEL_URL=http://<the address it prints>:8080 npx expo start
//
// Options: --large (Gemma 4 E4B), --port 8080, --threads n.
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { networkInterfaces, homedir, platform, arch } from 'node:os'
import { join, dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { spawn, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'

const here = dirname(fileURLToPath(import.meta.url))
const pinned = JSON.parse(readFileSync(join(here, '../src/local/model/file.json'), 'utf8'))
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const large = args.includes('--large')
const port = Number(flag('port', '8080'))
const model = pinned.models.find((m) => m.id === (large ? 'e4b' : 'e2b'))
const cache = join(homedir(), '.cache', 'impulse')
const key = `${platform()}-${arch()}`
const build = pinned.server[key === 'linux-x64' ? 'linux-x64' : key === 'darwin-arm64' ? 'darwin-arm64' : '']

if (!build) {
  console.error(`No pinned llama.cpp build for ${key}. Install llama.cpp yourself and run: llama-server -m <model> --jinja -c ${pinned.window} --host 0.0.0.0 --port ${port}`)
  process.exit(1)
}

async function sha256(path) {
  const h = createHash('sha256')
  await pipeline(createReadStream(path), h)
  return h.digest('hex')
}

/** Downloads `url` to `path` once, resuming a part, and checks it. */
async function fetchChecked(url, path, sum, size) {
  if (existsSync(path)) {
    if ((await sha256(path)) === sum) return
    console.error(`${path} does not match its checksum: fetching it again.`)
  }
  mkdirSync(dirname(path), { recursive: true })
  const part = `${path}.part`
  const have = existsSync(part) ? statSync(part).size : 0
  console.log(`Fetching ${url.split('/').pop()}${size ? ` (${(size / 1e9).toFixed(2)} GB)` : ''}...`)
  const r = await fetch(url, { headers: have ? { range: `bytes=${have}-` } : {} })
  if (!r.ok || !r.body) throw new Error(`${url} answered ${r.status}`)
  await pipeline(Readable.fromWeb(r.body), createWriteStream(part, { flags: have && r.status === 206 ? 'a' : 'w' }))
  if ((await sha256(part)) !== sum) throw new Error(`${url} did not match its pinned checksum. Delete ${part} and try again.`)
  renameSync(part, path)
}

const serverDir = join(cache, `llama-${pinned.server.build}`)
const archive = `${serverDir}.tar.gz`
const binary = () => {
  const found = execFileSync('find', [serverDir, '-name', 'llama-server', '-type', 'f'], { encoding: 'utf8' }).trim().split('\n')[0]
  if (!found) throw new Error(`llama-server is not in ${serverDir}`)
  return found
}

if (!existsSync(serverDir)) {
  await fetchChecked(build.url, archive, build.sha256.replace(/^sha256:/, ''))
  mkdirSync(serverDir, { recursive: true })
  execFileSync('tar', ['-xzf', archive, '-C', serverDir])
}
const modelFile = join(cache, 'models', model.file)
await fetchChecked(model.url, modelFile, model.sha256, model.bytes)

const lan = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address ?? 'localhost'
console.log(`\n${model.name} is starting. Point the app at it:\n  EXPO_PUBLIC_DEV_MODEL_URL=http://${lan}:${port} npx expo start\n`)
const bin = binary()
const server = spawn(bin, ['-m', modelFile, '--jinja', '-c', String(pinned.window), '--host', '0.0.0.0', '--port', String(port), ...(flag('threads') ? ['-t', flag('threads')] : [])], {
  stdio: 'inherit',
  env: { ...process.env, LD_LIBRARY_PATH: [dirname(bin), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') },
})
server.on('exit', (code) => process.exit(code ?? 0))
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.kill(sig))
