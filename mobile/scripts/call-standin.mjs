// A stand-in for the voice on a call, for trying the app's call on an emulator or a phone with no model and no
// spend. It sits in front of a real Impulse server on this machine: everything the app asks goes through to the
// server unchanged (signing in, the chat, POST /api/call), and only the call's socket is answered here.
//
// On the socket it speaks as the server does (shared/call.ts): it waits for the start message, then plays a tone in
// 20 ms frames of 8 kHz mu-law, one second on and one off, and counts the frames the app sends. Every five seconds
// it sends "clear", as the server does when the person speaks over Impulse. It prints one line a second, so a run
// shows whether sound flows both ways, whether it keeps flowing with the screen locked, and how loud the
// microphone is.
//
//   # the server, in the repository root, with a database of its own and no model keys
//   PORT=3111 ... npm start
//   # this, in mobile/
//   node scripts/call-standin.mjs            # listens on 3112, passes on to 3111
//   EXPO_PUBLIC_API_URL=http://localhost:3112 npx expo start
//   adb reverse tcp:3112 tcp:3112
//
// STANDIN_SECONDS ends the call from this side after that many seconds, as Impulse does when it says goodbye.
import { createServer, request } from 'node:http'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../../package.json', import.meta.url))
const { WebSocketServer } = require('ws')

const PORT = Number(process.env.STANDIN_PORT ?? 3112)
const SERVER = Number(process.env.SERVER_PORT ?? 3111)
const HANG_UP_AFTER = Number(process.env.STANDIN_SECONDS ?? 0)
const RATE = 8000
const FRAME = 160

// The same conversion as shared/call.ts, written out so this script needs nothing built.
function toUlaw(sample) {
  const sign = sample < 0 ? 0x80 : 0
  const s = Math.min(32635, Math.abs(sample)) + 0x84
  let exp = 7
  for (let mask = 0x4000; (s & mask) === 0 && exp > 0; mask >>= 1) exp--
  return ~(sign | (exp << 4) | ((s >> (exp + 3)) & 0x0f)) & 0xff
}
const TABLE = new Int16Array(256)
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4)
  TABLE[i] = u & 0x80 ? 0x84 - t : t - 0x84
}

/** One 20 ms frame of a 440 Hz tone, starting at sample `n`. */
function tone(n) {
  const out = Buffer.alloc(FRAME)
  for (let i = 0; i < FRAME; i++) out[i] = toUlaw(Math.round(Math.sin((2 * Math.PI * 440 * (n + i)) / RATE) * 9000))
  return out
}

const server = createServer((req, res) => {
  const pass = request({ host: '127.0.0.1', port: SERVER, path: req.url, method: req.method, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers)
    answer.pipe(res)
  })
  pass.on('error', () => {
    res.writeHead(502)
    res.end('The Impulse server on this machine is not answering.')
  })
  req.pipe(pass)
})

const sockets = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => {
  if (!String(req.url).startsWith('/api/voice/stream')) return socket.destroy()
  sockets.handleUpgrade(req, socket, head, (ws) => call(ws))
})

function call(ws) {
  let sid = ''
  let got = 0
  let loud = 0
  let sent = 0
  let n = 0
  let second = 0
  const timers = []
  const say = (line) => console.log(`[call ${sid || 'unnamed'}] ${line}`)
  ws.on('message', (data) => {
    let m
    try {
      m = JSON.parse(String(data))
    } catch {
      return
    }
    if (m.event === 'start' && !sid) {
      sid = m.start?.streamSid ?? ''
      say(`started for call ${m.start?.customParameters?.call}`)
      // The tone, in real time: one second of sound, one of silence.
      timers.push(setInterval(() => {
        if (Math.floor(n / RATE) % 2 === 0) {
          ws.send(JSON.stringify({ event: 'media', streamSid: sid, media: { payload: tone(n).toString('base64') } }))
          sent++
        }
        n += FRAME
      }, 20))
      timers.push(setInterval(() => {
        second++
        say(`second ${second}: ${got} frames from the app (loudest sample ${loud}), ${sent} frames sent`)
        got = 0
        loud = 0
        sent = 0
        if (second % 5 === 0) ws.send(JSON.stringify({ event: 'clear', streamSid: sid }))
        if (HANG_UP_AFTER && second >= HANG_UP_AFTER) ws.close()
      }, 1000))
    } else if (m.event === 'media' && typeof m.media?.payload === 'string') {
      const bytes = Buffer.from(m.media.payload, 'base64')
      if (bytes.length !== FRAME) say(`a frame of ${bytes.length} bytes, not ${FRAME}`)
      got++
      for (const b of bytes) loud = Math.max(loud, Math.abs(TABLE[b]))
    } else if (m.event === 'stop') {
      say('the app ended the call')
      ws.close()
    }
  })
  ws.on('close', () => {
    for (const t of timers) clearInterval(t)
    say('closed')
  })
}

server.listen(PORT, () => console.log(`The stand-in voice is on ${PORT}, passing everything else to the server on ${SERVER}.`))
