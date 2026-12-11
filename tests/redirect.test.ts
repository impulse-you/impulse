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

test('a saved profile goes on to Say hi in Settings, never into the in-app chat, unless they were following a link', async () => {
  const { afterProfile } = await import('../web/src/lib/first-run.ts')
  for (const start of [undefined, '/', '/?x=1', '/settings', '/chat', '/chats', '/chat/g1', '/chats?x=1', '//evil.example', '/\\evil.example', 'https://evil.example', 42])
    assert.equal(afterProfile(start), '/settings', `Say hi in Settings from ${start}`)
  for (const link of ['/chat/join/abc', '/invite/xyz', '/c/abc?send=1', '/s/tok', '/p/p1/share', '/connect/whatsapp', '/vault', '/api/connect/google?t=abc'])
    assert.equal(afterProfile(link), link, `the link they were following: ${link}`)
})

test('the old step that offered Google after the profile is gone: its address leads where the step went on to', async () => {
  const boot = await import('../src/web/boot.ts')
  assert.equal(boot.isPage('/connect-google'), true, 'still answered (and redirected), not a 404')
  assert.equal('STEP' in boot, false, 'no page is served there any more')
  // A page loaded before the step was removed still sends a just-saved profile here.
  assert.equal(go('/connect-google', done), '/settings')
  assert.equal(go('/connect-google/', done), '/settings')
  assert.equal(go('/connect-google?next=%2Fc%2Fabc%3Fsend%3D1', done), '/c/abc?send=1', 'the link they were following')
  assert.equal(go('/connect-google?next=%2Fchat%2Fjoin%2Fabc', done), '/chat/join/abc')
  for (const chat of ['%2F', '%2F%3Fx%3D1', '%2Fchat', '%2Fchats', '%2Fchat%2Fg1']) assert.equal(go(`/connect-google?next=${chat}`, done), '/settings', `never into the in-app chat: ${chat}`)
  // A connection started from the step comes back to it with Google's answer.
  assert.equal(go('/connect-google?connected=google', done), '/settings')
  assert.equal(go('/connect-google?next=%2Fvault&error=access_denied', done), '/vault')
  assert.equal(go('/connect-google?next=https%3A%2F%2Fevil.example', done), '/settings', 'only same-site paths are kept')
  assert.equal(go('/connect-google?next=%2F%2Fevil.example', done), '/settings')
  assert.equal(go('/connect-google?next=%2Fconnect-google%3Fnext%3D%252Fvault', done), '/connect-google?next=%2Fvault', 'a step inside a step unwinds one at a time')
  assert.equal(go('/connect-google?next=%2Fvault'), '/signin?next=%2Fvault', 'signed out: sign in first')
  assert.equal(go('/connect-google'), '/signin?next=%2Fsettings')
  assert.equal(go('/connect-google?next=%2Fvault', fresh), '/profile?next=%2Fvault', 'no profile yet: the profile first')
  assert.equal(go('/connect-google', fresh), '/profile')
})

test('a next path must still be this site once a browser has read it', async () => {
  // A browser drops tabs and line breaks from an address, so "/\t/evil.example" is read as "//evil.example".
  const { afterSignIn } = await import('../web/src/lib/install.ts')
  const { afterProfile } = await import('../web/src/lib/first-run.ts')
  for (const bad of ['//evil.example', '/\\evil', '/\\/evil', 'https://evil.example', '/\t/evil.example', '/\n/evil.example', '/\r\n/evil.example', '/\t\\evil.example', 'javascript:alert(1)', 'evil.example']) {
    const next = encodeURIComponent(bad)
    assert.equal(go(`/signin?next=${next}`, done), '/', `after sign-in: ${JSON.stringify(bad)}`)
    assert.equal(go(`/signin?next=${next}`, fresh), '/profile', `on to the profile: ${JSON.stringify(bad)}`)
    assert.equal(go(`/connect-google?next=${next}`, done), '/settings', `from the old step: ${JSON.stringify(bad)}`)
    assert.equal(afterSignIn(bad, false), '/', `the sign-in page: ${JSON.stringify(bad)}`)
    assert.equal(afterSignIn(bad, true), '/', `the installed app: ${JSON.stringify(bad)}`)
    assert.equal(afterProfile(bad), '/settings', `the profile: ${JSON.stringify(bad)}`)
  }
  // A path of this site is sent as a browser would read it, so nothing in it can break the answer's header.
  assert.equal(go('/signin?next=%2Fva%09ult%3Fa%3D1', done), '/vault?a=1')
  assert.equal(go('/signin?next=%2Fsettings%23connectors', done), '/settings#connectors')
  assert.equal(afterSignIn('/va\tult?a=1', false), '/vault?a=1')
  assert.equal(afterProfile('/va\nult?a=1#top'), '/vault?a=1#top')
})
