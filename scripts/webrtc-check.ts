// Live check of the WhatsApp call path: a WebRTC offer (from headless
// Chromium with a fake microphone, standing in for WhatsApp's) goes to
// OpenAI as a call, OpenAI's answer goes back, media connects, and our
// sideband control attaches, runs, and hangs up. A few cents.
// Usage: node --env-file=.env scripts/webrtc-check.ts
import { chromium } from 'playwright-core'
import { webrtcCall, control, hangup, type CallPlan } from '../src/voice/calls.ts'

const b = await chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] })
const page = await b.newPage()
await page.goto('about:blank')
const offer = await page.evaluate(async () => {
  const pc = new RTCPeerConnection()
  ;(window as unknown as { pc: RTCPeerConnection }).pc = pc
  // A tone as the caller's voice (WebAudio, so no microphone permission is needed).
  const ac = new AudioContext()
  const osc = ac.createOscillator()
  const dest = ac.createMediaStreamDestination()
  osc.connect(dest)
  osc.start()
  for (const t of dest.stream.getTracks()) pc.addTrack(t, dest.stream)
  await pc.setLocalDescription(await pc.createOffer())
  await new Promise<void>((r) => (pc.iceGatheringState === 'complete' ? r() : pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r())))
  return pc.localDescription!.sdp
})
let toolRan = false
const transcript: string[] = []
const plan: CallPlan = {
  instructions: 'You are a test voice. Say "hello" once, then call the ping tool, then stop.',
  tools: [{ type: 'function', name: 'ping', description: 'A test tool.', parameters: { type: 'object', properties: {} } }],
  async run(name) {
    toolRan = name === 'ping'
    return 'pong'
  },
  async finish(t) {
    transcript.push(...t)
  },
}
const t0 = Date.now()
const { answer, callId } = await webrtcCall(offer, plan)
console.log(`call ${callId.slice(0, 10)}… answer SDP ${answer.length} bytes in ${Date.now() - t0} ms`)
await page.evaluate(async (sdp) => {
  const pc = (window as unknown as { pc: RTCPeerConnection }).pc
  await pc.setRemoteDescription({ type: 'answer', sdp })
}, answer)
const done = control(callId, plan)
const state = await page.evaluate(async () => {
  const pc = (window as unknown as { pc: RTCPeerConnection }).pc
  for (let i = 0; i < 40 && pc.connectionState !== 'connected'; i++) await new Promise((r) => setTimeout(r, 250))
  return pc.connectionState
})
console.log('media connection:', state)
await new Promise((r) => setTimeout(r, 12_000))
await hangup(callId)
await Promise.race([done, new Promise((r) => setTimeout(r, 8000))])
console.log('tool called over the sideband:', toolRan)
console.log('transcript:', transcript.join(' / ') || '(none)')
await b.close()
process.exit(state === 'connected' ? 0 : 1)
