// Where a page request is sent first. Someone who opens a connect link and signs up comes back to it after
// the profile step, and new people land on Settings, not straight in a chat app.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pageRedirect } from '../src/web/boot.ts'
import type { User } from '../src/db/repo.ts'

const go = (path: string, user?: Partial<User>) => pageRedirect(new URL(`https://app.impulse.you${path}`), user as User | undefined)
const fresh = { id: 'u', name: null, email: null } as Partial<User>
const done = { id: 'u', name: 'Dipali', email: 'd@example.com', birthDate: '1994-01-19', gender: 'female' } as unknown as Partial<User>

test('the profile step keeps where they were going', () => {
  assert.equal(go('/signin?next=%2Fc%2Fabc%3Fsend%3D1', fresh), '/profile?next=%2Fc%2Fabc%3Fsend%3D1')
  assert.equal(go('/signin?next=https%3A%2F%2Fevil.example', fresh), '/profile', 'only same-site paths are kept')
  assert.equal(go('/settings', fresh), '/profile', 'Settings is where they land anyway')
  assert.equal(go('/connections', fresh), '/profile?next=%2Fconnections')
  assert.equal(go('/signin?next=%2Fc%2Fabc%3Fsend%3D1', done), '/c/abc?send=1', 'a complete profile goes straight there')
})

test('the old get-started step leads to Settings', () => {
  assert.equal(go('/get-started', done), '/settings')
  assert.equal(go('/get-started'), '/signin')
})

test('the old get-started address is still answered (and redirected), not a 404', async () => {
  const { isPage } = await import('../src/web/boot.ts')
  assert.equal(isPage('/get-started'), true)
})

test('a browser lands on Settings after sign-in, only the installed app on Chat', async () => {
  // The server cannot tell a browser from the installed app: a chat address goes to the start, which can.
  assert.equal(go('/signin?next=%2Fchat', done), '/')
  assert.equal(go('/signin?next=%2Fchats', done), '/')
  assert.equal(go('/signin?next=%2Fchat%2Fg1', done), '/')
  assert.equal(go('/signin?next=%2Fchat%2Fjoin%2Fabc', done), '/chat/join/abc', 'a group invite still gets there')
  assert.equal(go('/signin?next=%2Fchatter', done), '/chatter', 'only chat addresses')
  const { afterSignIn } = await import('../web/src/lib/install.ts')
  assert.equal(afterSignIn('/chat', false), '/')
  assert.equal(afterSignIn('/chat/g1', false), '/')
  assert.equal(afterSignIn('/chats?x=1', false), '/')
  assert.equal(afterSignIn('/chat/join/abc', false), '/chat/join/abc')
  assert.equal(afterSignIn('/chat/g1', true), '/chat/g1', 'the installed app goes back to the chat')
  assert.equal(afterSignIn('/connections', false), '/connections')
  assert.equal(afterSignIn('//evil.example', false), '/')
})

test('the step after the profile: answered, only for someone signed in with a profile, carrying where they were going', async () => {
  const { isPage } = await import('../src/web/boot.ts')
  assert.equal(isPage('/connect-google'), true)
  assert.equal(go('/connect-google?next=%2Fvault'), '/signin?next=%2Fconnect-google%3Fnext%3D%252Fvault', 'signed out: sign in first')
  assert.equal(go('/connect-google?next=%2Fvault', fresh), '/profile?next=%2Fconnect-google%3Fnext%3D%252Fvault', 'no profile yet: the profile first')
  assert.equal(go('/connect-google', done), undefined)
  const { afterProfile, afterStep, stepNext } = await import('../web/src/lib/first-run.ts')
  assert.equal(afterProfile(undefined), '/connect-google', 'a new profile goes on to the step')
  assert.equal(afterProfile('/c/abc?send=1'), '/connect-google?next=%2Fc%2Fabc%3Fsend%3D1', 'and keeps where they were going')
  assert.equal(afterProfile('/connect-google?next=%2Fvault'), '/connect-google?next=%2Fvault', 'a step address is used as it is')
  assert.equal(afterProfile('/api/connect/google?t=abc'), '/api/connect/google?t=abc', 'a connect link from chat goes straight on: Google is not offered twice')
  assert.equal(afterProfile('//evil.example'), '/connect-google', 'only same-site paths are kept')
  assert.equal(stepNext('/vault'), '/vault')
  assert.equal(stepNext('/connect-google?next=%2Fvault'), undefined, 'never back to the step itself')
  assert.equal(stepNext('https://evil.example'), undefined)
})

test('after the step a new person goes on to Say hi in Settings, never into the in-app chat, unless they were following a link', async () => {
  const { afterStep } = await import('../web/src/lib/first-run.ts')
  for (const start of [undefined, '/', '/?x=1', '/settings', '/chat', '/chats', '/chat/g1', '/chats?x=1', '/connect-google', '//evil.example', 'https://evil.example'])
    assert.equal(afterStep(start), '/settings', `Say hi in Settings from ${start}`)
  for (const link of ['/chat/join/abc', '/invite/xyz', '/c/abc?send=1', '/s/tok', '/p/p1/share', '/connect/whatsapp', '/vault'])
    assert.equal(afterStep(link), link, `the link they were following: ${link}`)
})
