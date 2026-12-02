// What a picture or a video needs before it is sent, as WhatsApp prepares one: a picture is made smaller
// (its long edge at most 1600 px, as WhatsApp's standard quality), and both get their size in pixels and a
// tiny blurred preview. The bubble then has its right shape and something to show the moment it appears,
// before the file itself has loaded.

export const LONG_EDGE = 1600
export interface Prepared { blob: Blob; mime: string; name: string; w?: number; h?: number; thumb?: string; seconds?: number; /** A video's first frame as a picture, sent beside it. */ poster?: Blob }

/** The size a picture is sent at: scaled so its long edge is at most `max`, never enlarged. */
export function fit(w: number, h: number, max = LONG_EDGE): { w: number; h: number } {
  const long = Math.max(w, h)
  if (!long || long <= max) return { w, h }
  const k = max / long
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) }
}

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
const toBlob = (c: HTMLCanvasElement, type: string, q: number) => new Promise<Blob | null>((r) => c.toBlob(r, type, q))

/** A preview of about a kilobyte: 24 px on its long edge, to be shown blurred. */
function tiny(src: CanvasImageSource, w: number, h: number): string | undefined {
  try {
    const s = fit(w, h, 24)
    const c = canvasOf(s.w, s.h)
    c.getContext('2d')!.drawImage(src, 0, 0, s.w, s.h)
    const url = c.toDataURL('image/jpeg', 0.5)
    return url.length < 2800 ? url : undefined
  } catch {
    return undefined
  }
}

/** A picture ready to send. Anything that cannot be read as a picture here goes as it is. */
export async function prepareImage(file: File): Promise<Prepared> {
  const as = { blob: file as Blob, mime: file.type || 'image/jpeg', name: file.name }
  // A moving GIF would become one still frame: it goes untouched.
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') return as
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const s = fit(bmp.width, bmp.height)
    const thumb = tiny(bmp, bmp.width, bmp.height)
    // Already small and already a JPEG: nothing to gain by drawing it again.
    if (s.w === bmp.width && file.type === 'image/jpeg' && file.size < 1_200_000) return { ...as, w: bmp.width, h: bmp.height, ...(thumb ? { thumb } : {}) }
    const c = canvasOf(s.w, s.h)
    c.getContext('2d')!.drawImage(bmp, 0, 0, s.w, s.h)
    const blob = await toBlob(c, 'image/jpeg', 0.82)
    if (!blob) return { ...as, w: bmp.width, h: bmp.height }
    return { blob, mime: 'image/jpeg', name: file.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg', w: s.w, h: s.h, ...(thumb ? { thumb } : {}) }
  } catch {
    return as
  }
}

/**
 * A video's size, length and first frame. The video itself goes as it is. The first frame is sent beside it as
 * a picture (long edge 480 px), so its bubble shows it at once: an iPhone leaves a video element that has not
 * played black. The frame is taken once the video has actually moved to it ("seeked"), not when data first
 * arrives, which an iPhone may never report for a muted video (as Tinode's preview waits for the frame).
 */
export function prepareVideo(file: File): Promise<Prepared> {
  const as = { blob: file as Blob, mime: file.type || 'video/mp4', name: file.name }
  return new Promise((resolve) => {
    const v = document.createElement('video')
    const url = URL.createObjectURL(file)
    let over = false
    const done = (extra: Partial<Prepared> = {}) => {
      if (over) return
      over = true
      window.clearTimeout(timer)
      URL.revokeObjectURL(url)
      v.removeAttribute('src')
      resolve({ ...as, ...extra })
    }
    // A video the phone cannot open here still goes, without its preview.
    const timer = window.setTimeout(() => done(v.videoWidth ? { w: v.videoWidth, h: v.videoHeight, ...(Number.isFinite(v.duration) ? { seconds: Math.round(v.duration) } : {}) } : {}), 6000)
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.onloadedmetadata = () => {
      // A little in, past a black first frame.
      v.currentTime = Number.isFinite(v.duration) ? Math.min(0.5, v.duration / 2) : 0.1
    }
    v.onseeked = async () => {
      const w = v.videoWidth, h = v.videoHeight
      const seconds = Number.isFinite(v.duration) ? Math.round(v.duration) : undefined
      if (!w || !h) return done(seconds !== undefined ? { seconds } : {})
      const thumb = tiny(v, w, h)
      let poster: Blob | undefined
      try {
        const s = fit(w, h, 480)
        const c = canvasOf(s.w, s.h)
        c.getContext('2d')!.drawImage(v, 0, 0, s.w, s.h)
        poster = (await toBlob(c, 'image/jpeg', 0.75)) ?? undefined
      } catch {
        /* sent without a picture of its first frame */
      }
      done({ w, h, ...(seconds !== undefined ? { seconds } : {}), ...(thumb ? { thumb } : {}), ...(poster ? { poster } : {}) })
    }
    v.onerror = () => done()
    v.src = url
    v.load()
  })
}
