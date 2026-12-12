// Calling a trusted person's Impulse from the web (issue #359), on an iPhone (WebKit), an Android phone (Chromium)
// (the web app added to the home screen on both) and a computer. Beside the chat's call button a down arrow lists whose Impulse to call: Impulse first, then each
// person trusted both ways. Picking one opens the call's screen named for them and asks the server for a call to
// that person. With nobody trusted, or with trusted people paused, there is no arrow. On Connections, a trusted
// person has a call button of their own, and their sheet has "Call their Impulse", which closes the sheet and opens
// the same call. With many trusted people the arrow's list names the first five and points to Connections. Back from the call's
// screen makes it small and leaves the page beneath where it was.
//
// Stand-ins, as the test browser has no Impulse to talk to: the list of trusted people (made-up names), and the
// call's server (its id, and a socket that sends nothing, so the call stays "Calling…"). No call is stored.
//
//   CHAT_BASE=http://localhost:3127 CHAT_SESSION=<token> node scripts/chat-checks/call-who.mjs
//
// Every line ends in true when it passes. An engine that is not installed on this machine is said, and not counted.
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { webkit, chromium, devices } = require('playwright-core')
const base = process.env.CHAT_BASE ?? 'http://localhost:3110'
const token = process.env.CHAT_SESSION ?? ''

const DEVICES = [
  ['iPhone', webkit, devices['iPhone 15'], 'iPhone'],
  ['Android', chromium, devices['Pixel 7'], 'Linux armv8l'],
  ['Computer', chromium, { viewport: { width: 1440, height: 900 } }, undefined],
]
const PEOPLE = [
  { userId: 'u-asha', name: 'Asha Rao', phone: '+12025550142', myGrant: null, theirGrant: null, status: 'active', connectionId: 'c1' },
  { userId: 'u-dev', name: 'Dev Shah', phone: '+12025550143', myGrant: null, theirGrant: null, status: 'pending_theirs', connectionId: 'c2' },
  { userId: 'u-mina', name: 'Mina Okafor', phone: '+12025550144', myGrant: null, theirGrant: null, status: 'active', connectionId: 'c3' },
]
let failed = false
const say = (line, ok, detail) => {
  console.log(`${line}:`, ok)
  if (!ok) (failed = true), detail !== undefined && console.log('   ', JSON.stringify(detail))
}

for (const [name, engine, device, platform] of DEVICES) {
  let browser
  try {
    browser = await engine.launch(engine === chromium ? { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } : {})
  } catch (e) {
    console.log(`${name}: its engine is not installed on this machine, so it was not checked (${String(e.message).split('\n')[0].slice(0, 80)})`)
    continue
  }
  const open = async (connections, old = false) => {
    const ctx = await browser.newContext({ ...device, ...(engine === chromium ? { permissions: ['microphone'] } : {}) })
    await ctx.addCookies([{ name: 'imp_s', value: token, url: base, httpOnly: true, sameSite: 'Lax' }])
    await ctx.addInitScript((platform) => {
      if (platform) Object.defineProperty(navigator, 'platform', { get: () => platform })
      // On a phone the chat is the web app added to the home screen, so the page is told it is that.
      if (platform) {
        const real = window.matchMedia.bind(window)
        window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false } : real(q))
      }
      try { localStorage.setItem('impulse:push-asked', '1') } catch {}
      // WebKit here has no microphone to give: a silent one stands in.
      const md = navigator.mediaDevices
      if (md) md.getUserMedia = async () => { const c = new AudioContext(); return c.createMediaStreamDestination().stream }
    }, platform)
    const p = await ctx.newPage()
    const asked = []
    await p.route('**/api/connections', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ link: `${base}/c/x`, ...connections }) }))
    // The server says whose Impulse the call is to. `old` is a server from before these calls, which says nothing.
    await p.route('**/api/call', (r) => (asked.push(r.request().postDataJSON()), r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: '00000000-0000-4000-8000-00000000ca11', ...(old ? {} : { to: r.request().postDataJSON()?.to ?? null }) }) })))
    let sockets = 0
    await p.routeWebSocket(/\/api\/voice\/stream/, () => void sockets++)
    p.sockets = () => sockets
    return { ctx, p, asked }
  }
  const arrow = (p) => p.getByRole('button', { name: 'Choose whose Impulse to call' })

  // ---- The chat: the arrow, its list, and the call it starts.
  {
    const { ctx, p, asked } = await open({ connectionsOn: true, contacts: PEOPLE })
    await p.goto(base + '/chat', { waitUntil: 'networkidle' })
    await p.waitForTimeout(1200)
    say(`${name}: the arrow is beside the call button`, (await arrow(p).count()) === 1 && (await p.getByRole('button', { name: 'Voice call', exact: true }).count()) === 1)
    const a = await arrow(p).boundingBox()
    const c = await p.getByRole('button', { name: 'Voice call', exact: true }).boundingBox()
    say(`${name}: it sits right of the call button, on the same line, without covering it`, !!a && !!c && a.x >= c.x + c.width - 12 && Math.abs(a.y + a.height / 2 - (c.y + c.height / 2)) < 4, { a, c })
    await arrow(p).click()
    const items = await p.getByRole('menuitem').allInnerTexts()
    say(`${name}: it lists Impulse first, then each person trusted both ways`, JSON.stringify(items) === JSON.stringify(['Impulse', "Asha's Impulse", "Mina's Impulse"]), items)
    await p.getByRole('menuitem', { name: "Mina's Impulse" }).click()
    const call = p.getByRole('dialog', { name: "Call with Mina's Impulse" })
    await call.waitFor({ timeout: 8000 }).catch(() => {})
    say(`${name}: picking one opens the call named for them`, (await call.count()) === 1 && (await call.getByRole('heading', { name: "Mina's Impulse" }).count()) === 1)
    await p.waitForTimeout(800)
    say(`${name}: the server is asked for a call to that person`, JSON.stringify(asked) === JSON.stringify([{ to: 'u-mina' }]), asked)
    // Back makes the call small and leaves the chat beneath, at the same address.
    await p.goBack()
    await call.waitFor({ state: 'detached', timeout: 8000 }).catch(() => {})
    say(`${name}: Back makes the call small, on the chat`, new URL(p.url()).pathname === '/chat' && (await call.count()) === 0, new URL(p.url()).pathname)
    await ctx.close()
  }
  // ---- The plain button still calls their own Impulse, and the list's first row does too.
  {
    const { ctx, p, asked } = await open({ connectionsOn: true, contacts: PEOPLE })
    await p.goto(base + '/chat', { waitUntil: 'networkidle' })
    await p.waitForTimeout(1200)
    await p.getByRole('button', { name: 'Voice call', exact: true }).click()
    await p.getByRole('dialog', { name: 'Call with Impulse' }).waitFor({ timeout: 8000 }).catch(() => {})
    await p.waitForTimeout(800)
    say(`${name}: the call button itself still calls their own Impulse`, JSON.stringify(asked) === JSON.stringify([{}]), asked)
    await ctx.close()
  }
  // ---- Nobody trusted, and trusted people paused: no arrow.
  for (const [what, connections] of [['nobody trusted', { connectionsOn: true, contacts: [PEOPLE[1]] }], ['trusted people paused', { connectionsOn: false, contacts: PEOPLE }]]) {
    const { ctx, p } = await open(connections)
    await p.goto(base + '/chat', { waitUntil: 'networkidle' })
    await p.waitForTimeout(1200)
    say(`${name}: with ${what} there is no arrow, and the call button is there`, (await arrow(p).count()) === 0 && (await p.getByRole('button', { name: 'Voice call', exact: true }).count()) === 1)
    await ctx.close()
  }
  // ---- Many trusted people: the list stays short and points to Connections, where each has a call button.
  {
    const many = ['Asha Rao', 'Ravi Menon', 'Mina Okafor', 'Dev Shah', 'Lena Fischer', 'Omar Haddad', 'Sofia Marques', 'Kenji Mori', 'Priya Nair', 'Tom Baker'].map((name, i) => ({ userId: `m${i}`, name, phone: `+1202555010${i}`, myGrant: null, theirGrant: null, status: 'active', connectionId: `m${i}` }))
    const { ctx, p, asked } = await open({ connectionsOn: true, contacts: many })
    await p.goto(base + '/chat', { waitUntil: 'networkidle' })
    await p.waitForTimeout(1200)
    await arrow(p).click()
    const items = await p.getByRole('menuitem').allInnerTexts()
    const box = await p.getByRole('menu').boundingBox()
    say(`${name}: with ten trusted people the list names five and then points to them all`, JSON.stringify(items) === JSON.stringify(['Impulse', "Asha's Impulse", "Ravi's Impulse", "Mina's Impulse", "Dev's Impulse", "Lena's Impulse", 'All trusted people']), items)
    say(`${name}: and stays under half the screen`, !!box && box.height < p.viewportSize().height / 2, box)
    await p.getByRole('menuitem', { name: 'All trusted people' }).click()
    await p.waitForURL(/\/connections$/, { timeout: 8000 }).catch(() => {})
    await p.getByRole('button', { name: "Call Kenji's Impulse" }).waitFor({ timeout: 8000 }).catch(() => {})
    const buttons = await p.getByRole('button', { name: /^Call .+'s Impulse$/ }).count()
    say(`${name}: that row opens Connections, where every trusted person has a call button`, new URL(p.url()).pathname === '/connections' && buttons === 10, { at: new URL(p.url()).pathname, buttons })
    await p.getByRole('button', { name: "Call Kenji's Impulse" }).click()
    const call = p.getByRole('dialog', { name: "Call with Kenji's Impulse" })
    await call.waitFor({ timeout: 8000 }).catch(() => {})
    await p.waitForTimeout(800)
    say(`${name}: a tap on one calls that person's Impulse`, (await call.count()) === 1 && JSON.stringify(asked) === JSON.stringify([{ to: 'm7' }]), asked)
    await ctx.close()
  }
  // ---- A server from before these calls would ring their own Impulse: the call is ended, never shown as someone's.
  {
    const { ctx, p } = await open({ connectionsOn: true, contacts: PEOPLE }, true)
    await p.goto(base + '/chat', { waitUntil: 'networkidle' })
    await p.waitForTimeout(1200)
    await arrow(p).click()
    await p.getByRole('menuitem', { name: "Asha's Impulse" }).click()
    const told = p.getByText('Calling someone else’s Impulse is not available yet. Please try again in a little while.')
    await told.waitFor({ timeout: 8000 }).catch(() => {})
    say(`${name}: a server that does not say whose Impulse it rang gets no call, and the person is told`, (await told.count()) === 1 && p.sockets() === 0, { sockets: p.sockets() })
    await ctx.close()
  }
  // ---- Connections: the trusted person's sheet.
  {
    const { ctx, p, asked } = await open({ connectionsOn: true, contacts: PEOPLE })
    await p.goto(base + '/connections', { waitUntil: 'networkidle' })
    await p.waitForTimeout(800)
    await p.getByText('Asha Rao', { exact: true }).first().click()
    const sheet = p.getByRole('dialog', { name: 'Asha Rao' })
    await sheet.waitFor({ timeout: 5000 }).catch(() => {})
    const buttons = await sheet.getByRole('button').allInnerTexts()
    say(`${name}: a trusted person's sheet has Call their Impulse above Remove and Block`, JSON.stringify(buttons.filter((b) => b && b !== 'Close')) === JSON.stringify(['Call their Impulse', 'Remove from trusted people', 'Block', 'Cancel']), buttons)
    await sheet.getByRole('button', { name: 'Call their Impulse' }).click()
    const call = p.getByRole('dialog', { name: "Call with Asha's Impulse" })
    await call.waitFor({ timeout: 8000 }).catch(() => {})
    await p.waitForTimeout(800)
    say(`${name}: it closes the sheet and opens the call to them`, (await call.count()) === 1 && (await sheet.count()) === 0 && JSON.stringify(asked) === JSON.stringify([{ to: 'u-asha' }]), asked)
    await p.goBack()
    await p.waitForTimeout(600)
    say(`${name}: Back from the call stays on Connections`, new URL(p.url()).pathname === '/connections', new URL(p.url()).pathname)
    await ctx.close()
  }
  await browser.close()
}
process.exit(failed ? 1 : 0)
