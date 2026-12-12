// Makes src/lib/countries.ts: every country a phone number can be from, with its English name and dialling code.
// Run from mobile/: node scripts/countries.mjs
import { writeFileSync } from 'node:fs'
import { getCountries, getCountryCallingCode } from 'libphonenumber-js/min'

const names = new Intl.DisplayNames(['en'], { type: 'region' })
const list = getCountries().map((c) => ({ code: c, name: names.of(c) ?? c, dial: getCountryCallingCode(c) })).sort((a, b) => a.name.localeCompare(b.name))
const head = `// Every country a phone number can be from, by its name in English and its dialling code, for the sign-in screen's
// country list. The web client builds the same list in the browser (web/src/routes/signin.tsx) from
// libphonenumber-js and Intl.DisplayNames. The phone's JavaScript engine has no Intl.DisplayNames, so the list is
// made ahead of time, by the same rule: node scripts/countries.mjs
`
const body = `export interface Country { code: string; name: string; dial: string }\n\nexport const COUNTRIES: Country[] = [\n${list.map((c) => `  { code: '${c.code}', name: ${JSON.stringify(c.name)}, dial: '${c.dial}' },`).join('\n')}\n]\n`
writeFileSync(new URL('../src/lib/countries.ts', import.meta.url), head + body)
console.log(`wrote ${list.length} countries`)
