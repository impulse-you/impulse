// Calling Impulse from the web. The codec and the socket's messages are shared with the phone app (shared/call.ts).
// What is only the browser's is here: the worklet that carries the sound.
export * from '../../../shared/call.ts'
import { FRAME } from '../../../shared/call.ts'

/**
 * The worklet that carries sound both ways in 20 ms frames: what the microphone hears goes to the page to be
 * sent, and what Impulse says is queued to play. A "clear" drops what is queued, so Impulse stops at once
 * when spoken over.
 */
export const WORKLET = `
class ImpulseCall extends AudioWorkletProcessor {
  constructor() {
    super()
    this.out = []
    this.head = null
    this.at = 0
    this.buf = new Float32Array(${FRAME})
    this.n = 0
    this.port.onmessage = (e) => {
      if (e.data === 'clear') { this.out = []; this.head = null; this.at = 0 }
      else this.out.push(e.data)
    }
  }
  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0]
    if (input) for (let i = 0; i < input.length; i++) {
      this.buf[this.n++] = input[i]
      if (this.n === ${FRAME}) { this.port.postMessage(this.buf.slice(0)); this.n = 0 }
    }
    const output = outputs[0] && outputs[0][0]
    if (output) for (let i = 0; i < output.length; i++) {
      if (!this.head || this.at >= this.head.length) { this.head = this.out.shift() || null; this.at = 0 }
      output[i] = this.head ? this.head[this.at++] : 0
    }
    return true
  }
}
registerProcessor('impulse-call', ImpulseCall)
`
