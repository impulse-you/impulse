// The scripts Impulse runs inside web pages (src/local/browser/scripts.ts), in real engines: WebKit as on an iPhone
// and Chromium as on Android, against the fixture pages beside this file. A passing line ends in true, so a printed
// false is a failure. Run from mobile/: node scripts/browser-checks.mjs
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { ACT, PAGE_TEXT, READ_PAGE, READ_RESULTS, SETTLE } from '../src/local/browser/scripts.ts'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(join(here, '../../package.json'))
const { webkit, chromium, devices } = require('playwright-core')
const page = (name) => pathToFileURL(join(here, 'fixtures', `${name}.html`)).href
let failed = 0
const say = (what, ok) => {
  if (!ok) failed++
  console.log(`${what}: ${ok}`)
}

for (const [name, engine, device] of [['iPhone', webkit, devices['iPhone 15']], ['Android', chromium, devices['Pixel 7']]]) {
  const browser = await engine.launch()
  const p = await (await browser.newContext({ ...device })).newPage()
  const read = () => p.evaluate(READ_PAGE)
  const act = (a) => p.evaluate(ACT(a))

  await p.goto(page('shop'))
  let r = await read()
  const search = r.items.find((i) => i.label === 'Search groceries')
  say(`${name}: the search field is read as a field`, search?.kind === 'field')
  say(`${name}: a hidden button is not read`, !r.items.some((i) => i.label === 'Hidden button'))
  say(`${name}: a select lists its options`, r.items.find((i) => i.kind === 'select')?.options?.includes('Tomorrow 8 to 10 am') === true)
  await act({ do: 'type', id: search.id, text: 'milk', submit: true })
  await p.evaluate(SETTLE)
  r = await read()
  say(`${name}: typing and submitting shows the results`, r.texts.some((t) => t.includes('Whole Milk 1 L')))
  const add = r.items.find((i) => i.label === 'Add to cart')
  await act({ do: 'click', id: add.id })
  say(`${name}: a click reaches the page's own handler`, (await read()).items.some((i) => i.label === 'Cart (1)'))
  const slot = (await read()).items.find((i) => i.kind === 'select')
  await act({ do: 'select', id: slot.id, text: 'tomorrow 6' })
  say(`${name}: an option is chosen by its words`, (await read()).items.find((i) => i.kind === 'select')?.value === 'Tomorrow 6 to 8 pm')
  const sub = (await read()).items.find((i) => i.kind === 'check')
  await act({ do: 'click', id: sub.id })
  say(`${name}: a checkbox is ticked`, (await read()).items.find((i) => i.kind === 'check')?.checked === true)
  say(`${name}: an element that is gone is said so`, (await act({ do: 'click', id: 9999 })).error === 'That element is no longer on the page.')

  await p.goto(page('checkout'))
  r = await read()
  const num = r.items.find((i) => i.label === 'Card number')
  say(`${name}: a card field is marked secret and its number never read`, num?.secret === true && num.value === undefined && !JSON.stringify(r).includes('4111'))
  say(`${name}: the security code field is marked secret`, r.items.find((i) => i.label === 'Security code')?.secret === true)
  say(`${name}: the order total is in the words read`, r.texts.some((t) => t.includes('Order total $8.48')))
  say(`${name}: a payment frame from another site is named`, r.frames.includes('js.stripe.com'))

  await p.goto(page('login'))
  r = await read()
  say(`${name}: a password field is secret and its words never read`, r.items.find((i) => i.label === 'Password')?.secret === true && !JSON.stringify(r).includes('hunter2'))
  say(`${name}: a human check is noticed`, r.captcha === true)

  await p.goto(page('react'))
  r = await read()
  await act({ do: 'type', id: r.items.find((i) => i.label === 'City').id, text: 'Lisbon' })
  say(`${name}: a field a page keeps its own value for hears the typing`, (await p.evaluate(PAGE_TEXT)).text.includes('You typed Lisbon'))
  await p.goto(page('google'))
  let found = await p.evaluate(READ_RESULTS)
  say(`${name}: Google's results are read with their real addresses, and its own pages left out`, JSON.stringify(found.results.map((x) => x.url)) === JSON.stringify(['https://www.moma.org/visit', 'https://en.wikipedia.org/wiki/Museum_of_Modern_Art']))
  await p.goto(page('sorry'))
  found = await p.evaluate(READ_RESULTS)
  say(`${name}: a results page that checks for a person is noticed`, found.captcha === true && found.results.length === 0)
  // A real search, only with IMPULSE_LIVE=1 (it reaches Bing): the first results page Impulse tries answers results.
  if (process.env.IMPULSE_LIVE === '1') {
    await p.goto('https://www.bing.com/search?q=museum%20of%20modern%20art%20opening%20hours', { waitUntil: 'domcontentloaded' })
    await p.waitForTimeout(2000)
    found = await p.evaluate(READ_RESULTS)
    say(`${name}: a live search on Bing reads results with real addresses`, found.results.length >= 3 && found.results.every((x) => /^https?:\/\//.test(x.url) && !x.url.includes('bing.com/ck')))
  }
  await browser.close()
}
process.exit(failed ? 1 : 0)
