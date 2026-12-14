// Trusted people, phone to phone: this phone is Ravi's; Asha's phone is played by the test with keys of its own. Codes
// arrive pasted into the chat, as they would from a messaging app.
import { Share } from 'react-native'
import { people, profile, questions } from '@/local/db/repo'
import { setModel } from '@/local/model'
import { scripted } from '@/local/model/scripted'
import { b64, connectCode, findCode, newIdentity, sealFor } from '@/local/people/codes'
import { identity } from '@/local/people/people'
import { handle } from '@/local/routes'
import { kickChat } from '@/local/engine/turn'
import { startWith } from '@/local/start'
import { nodeDb } from './helpers/nodedb'

jest.mock('@/lib/notify', () => ({ notifyAt: jest.fn(async () => undefined), cancelNotify: jest.fn(), cancelAllNotify: jest.fn() }))
jest.mock('expo-localization', () => ({ getCalendars: () => [{ timeZone: 'UTC' }], getLocales: () => [{ currencyCode: 'USD' }] }))

const asha = newIdentity()
const shared = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never)

beforeEach(async () => {
  shared.mockClear()
  setModel(scripted([]))
  await startWith(nodeDb())
  await profile.set({ name: 'Ravi', phone: '+15550000002' })
})

const paste = async (text: string) => {
  await handle('POST', '/chat/send', { id: `c${Math.random()}`, text })
  await kickChat()
  return ((await handle('GET', '/chat', undefined)).body as { items: Array<{ text: string; card?: { question?: string } }> }).items.at(-1)!
}
const lastShared = () => String((shared.mock.calls.at(-1)?.[0] as { message: string }).message)

test('a pasted connect code asks Ravi first, and his tap connects and sends his code back', async () => {
  const said = await paste(`Hi Ravi! ${connectCode({ key: b64(asha.publicKey), name: 'Asha', phone: '+15550000001' })}`)
  expect(said.text).toBe('Asha wants to connect their Impulse with yours.')
  expect((await people.list())[0]).toMatchObject({ name: 'Asha', status: 'asking_me' })
  await handle('POST', `/questions/${said.card!.question}`, { pick: 0 })
  expect((await people.list())[0]?.status).toBe('trusted')
  const back = findCode(lastShared())
  expect(back).toEqual({ kind: 'connect', card: { key: b64((await identity()).publicKey), name: 'Ravi', phone: '+15550000002', accept: true } })
})

test('a message from someone not connected is not opened', async () => {
  const code = sealFor(b64((await identity()).publicKey), asha, { t: 'ask', kind: 'message', text: 'hello' })
  expect((await paste(code)).text).toBe('That message is from an Impulse you have not connected with, so I did not open it.')
})

test('a question within what Asha may learn is answered and Ravi is told; one beyond it is refused and he is told', async () => {
  await people.put({ name: 'Asha', boxKey: b64(asha.publicKey), status: 'trusted', access: 'free_busy' })
  const me = b64((await identity()).publicKey)
  const free = await paste(sealFor(me, asha, { t: 'ask', kind: 'free', range: 'tomorrow' }))
  expect(free.text).toMatch(/^Asha's Impulse asked when you are free tomorrow\. I shared only the times you are free\./)
  const answer = findCode(lastShared())
  expect(answer?.kind === 'message' && (answer.open(asha) as { t: string }).t).toBe('answer')
  shared.mockClear()
  const events = await paste(sealFor(me, asha, { t: 'ask', kind: 'events', range: 'tomorrow' }))
  expect(events.text).toMatch(/which is more than you let them learn, so I did not answer/)
  expect(shared).not.toHaveBeenCalled()
})

test('Asha’s acceptance completes a connection Ravi started', async () => {
  await people.put({ name: 'Asha', boxKey: b64(asha.publicKey), status: 'asked', access: 'free_busy' })
  const said = await paste(connectCode({ key: b64(asha.publicKey), name: 'Asha', accept: true }))
  expect(said.text).toMatch(/^You are now connected with Asha's Impulse\./)
  expect(await questions.open()).toEqual([])
})

test('an answer to a code this phone has no record of still needs Ravi’s tap, and sends nothing back', async () => {
  const said = await paste(connectCode({ key: b64(asha.publicKey), name: 'Asha', accept: true }))
  expect(said.text).toBe('Asha answered your code to connect.')
  expect((await people.list())[0]?.status).toBe('asking_me')
  await handle('POST', `/questions/${said.card!.question}`, { pick: 0 })
  expect((await people.list())[0]?.status).toBe('trusted')
  expect(shared).not.toHaveBeenCalled()
})
