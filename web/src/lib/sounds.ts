// The two small sounds WhatsApp makes inside an open chat: one as a message leaves, one as a message
// arrives. They are made here from tones (no recordings), short and soft. A phone on silent stays silent:
// sound made this way follows the ringer switch.
let ctx: AudioContext | undefined
let unlocked = false

/** A phone lets a page make sound only after a touch: the first touch readies it. */
export function readySounds(): void {
  if (unlocked || typeof window === 'undefined') return
  const unlock = () => {
    try {
      const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!C) return
      ctx ??= new C()
      void ctx.resume()
      unlocked = true
    } catch {
      /* no sound on this device */
    }
    window.removeEventListener('touchend', unlock)
    window.removeEventListener('mousedown', unlock)
  }
  window.addEventListener('touchend', unlock, { passive: true })
  window.addEventListener('mousedown', unlock, { passive: true })
}

function tone(from: number, to: number, at: number, len: number, peak: number) {
  if (!ctx) return
  const o = ctx.createOscillator()
  const g = ctx.createGain()
  o.type = 'sine'
  o.frequency.setValueAtTime(from, ctx.currentTime + at)
  o.frequency.exponentialRampToValueAtTime(to, ctx.currentTime + at + len)
  g.gain.setValueAtTime(0.0001, ctx.currentTime + at)
  g.gain.exponentialRampToValueAtTime(peak, ctx.currentTime + at + 0.012)
  g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + len)
  o.connect(g).connect(ctx.destination)
  o.start(ctx.currentTime + at)
  o.stop(ctx.currentTime + at + len + 0.02)
}

export function playSound(which: 'sent' | 'received' | 'rec-start' | 'rec-stop' | 'rec-cancel'): void {
  if (!ctx || !unlocked || ctx.state !== 'running' || document.visibilityState !== 'visible') return
  try {
    // Leaving: one quick rising pop. Arriving: two soft notes, the second lower.
    if (which === 'sent') tone(520, 880, 0, 0.09, 0.05)
    // Recording: a short rising blip as it starts, a falling one as it is sent, a low one as it is thrown away.
    else if (which === 'rec-start') tone(660, 990, 0, 0.07, 0.05)
    else if (which === 'rec-stop') tone(990, 700, 0, 0.08, 0.045)
    else if (which === 'rec-cancel') tone(330, 220, 0, 0.12, 0.04)
    else {
      tone(740, 700, 0, 0.1, 0.045)
      tone(560, 520, 0.09, 0.14, 0.04)
    }
  } catch {
    /* nothing to play it with */
  }
}
