import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { stackPngs } from '../src/media/stack.ts'

const solid = (w: number, h: number, [r, g, b]: number[]) => {
  const p = new PNG({ width: w, height: h })
  for (let i = 0; i < p.data.length; i += 4) p.data.set([r!, g!, b!, 255], i)
  return new Uint8Array(PNG.sync.write(p))
}

test('screenshots of one moment become one picture: stacked, centred, on white', () => {
  const out = PNG.sync.read(Buffer.from(stackPngs([solid(40, 10, [255, 0, 0]), solid(20, 6, [0, 0, 255])], 4)))
  assert.deepEqual([out.width, out.height], [40, 20])
  const px = (x: number, y: number) => [...out.data.subarray((y * out.width + x) * 4, (y * out.width + x) * 4 + 3)]
  assert.deepEqual(px(0, 0), [255, 0, 0], 'the first is on top')
  assert.deepEqual(px(20, 12), [255, 255, 255], 'a white gap between them')
  assert.deepEqual(px(20, 16), [0, 0, 255], 'the second below, centred')
  assert.deepEqual(px(2, 16), [255, 255, 255], 'white beside a narrower one')
})
