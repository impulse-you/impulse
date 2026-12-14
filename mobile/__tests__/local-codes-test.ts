// Impulse to Impulse with no server: what a code carries, that only the person it is for can open a message, that it
// proves who sent it, and what the person's words let a trusted person learn.
import { accessOf, b64, connectCode, findCode, linkOf, newIdentity, sealFor, unb64, NEEDS } from '@/local/people/codes'

test('base64 for links goes there and back for every length', () => {
  for (let n = 0; n < 40; n++) {
    const bytes = new Uint8Array(Array.from({ length: n }, (_, i) => (i * 37 + n) & 255))
    expect(Array.from(unb64(b64(bytes)))).toEqual(Array.from(bytes))
    expect(b64(bytes)).toMatch(/^[A-Za-z0-9\-_]*$/)
  }
})

test('a connect code carries a key and what the sender says of themselves, pasted or as a link', () => {
  const me = newIdentity()
  const code = connectCode({ key: b64(me.publicKey), name: 'Asha', phone: '+919800000001' })
  expect(findCode(`Asha wants to connect. Paste this in Impulse ${code} thanks`)).toEqual({ kind: 'connect', card: { key: b64(me.publicKey), name: 'Asha', phone: '+919800000001' } })
  expect(findCode(`tap ${linkOf(code)}`)).toEqual(findCode(code))
  expect(findCode('no code here')).toBeUndefined()
  expect(findCode('IMPC1.bm90LWpzb24')).toBeUndefined()
})

test('a sealed message opens only on the phone it is for, and from the key it names', () => {
  const asha = newIdentity()
  const ravi = newIdentity()
  const eve = newIdentity()
  const code = sealFor(b64(ravi.publicKey), asha, { t: 'ask', q: 'free saturday?' })
  const found = findCode(code)
  expect(found?.kind).toBe('message')
  if (found?.kind !== 'message') return
  expect(found.from).toBe(b64(asha.publicKey))
  expect(found.open(ravi)).toEqual({ t: 'ask', q: 'free saturday?' })
  expect(() => found.open(eve)).toThrow(/not for this phone/)
  // A sender who swaps in their own key to pass as Asha cannot: the box no longer opens.
  const forged = code.replace(b64(asha.publicKey), b64(eve.publicKey))
  const f2 = findCode(forged)
  expect(f2?.kind === 'message' && (() => f2.open(ravi))).toThrow()
})

test('what a trusted person may learn comes from the person’s own words, free or busy by default', () => {
  expect(accessOf('')).toBe('free_busy')
  expect(accessOf('only when I am free or busy')).toBe('free_busy')
  expect(accessOf('she can see my calendar')).toBe('calendar')
  expect(accessOf('everything')).toBe('everything')
  expect(accessOf("don't share anything with him")).toBe('nothing')
  expect(NEEDS.events.includes('free_busy')).toBe(false)
})
