// Several screenshots of one moment (a cart, then its bill further down) are sent as one picture, one under the
// other, so the person gets a single message instead of a captioned one followed by a bare one.
import { PNG } from 'pngjs'

/** PNGs stacked top to bottom on white, each centred, with a thin gap between them. */
export function stackPngs(pngs: Uint8Array[], gap = 24): Uint8Array {
  const imgs = pngs.map((b) => PNG.sync.read(Buffer.from(b)))
  const width = Math.max(...imgs.map((i) => i.width))
  const height = imgs.reduce((h, i) => h + i.height, 0) + gap * (imgs.length - 1)
  const out = new PNG({ width, height })
  out.data.fill(255)
  let y = 0
  for (const img of imgs) {
    const x = Math.floor((width - img.width) / 2)
    PNG.bitblt(img, out, 0, 0, img.width, img.height, x, y)
    y += img.height + gap
  }
  return new Uint8Array(PNG.sync.write(out))
}
