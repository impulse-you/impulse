// shared/vault-forms.ts holds the vault's forms as data, for the Android app to draw. The web client draws the same
// forms in its own markup (web/src/components/vault-forms.tsx), with the labels written there. Each label and Add
// row is held equal here, and the rules both read (which form an item opens in, what Save needs, what is sent).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { FORMS, kindOf, keptHint, NEEDED, openExtras, readyToSave, SECTION_OF, toSave, KEPT, type Kind } from '../shared/vault-forms.ts'
import { SECRETS } from '../src/vault/vault.ts'

const web = readFileSync(new URL('../web/src/components/vault-forms.tsx', import.meta.url), 'utf8')

test("every label and Add row of the shared forms is in the web client's form, word for word", () => {
  for (const [kind, form] of Object.entries(FORMS)) {
    for (const f of [...form.fields, ...(form.extras ?? []).flatMap((e) => e.fields)]) {
      // The web writes a label as an attribute, or as a field's aria-label where an Add row names it.
      assert.ok(web.includes(`label="${f.label}"`) || web.includes(`aria-label="${f.label}"`), `${kind}: ${f.label}`)
      if (f.placeholder) assert.ok(web.includes(f.placeholder), `${kind}: placeholder ${f.placeholder}`)
    }
    for (const e of form.extras ?? []) assert.ok(web.includes(`<Extra label="${e.label}"`), `${kind}: Add ${e.label}`)
  }
})

test('a field is a secret in the form exactly when the vault never shows it again', () => {
  for (const form of Object.values(FORMS)) {
    for (const f of [...form.fields, ...(form.extras ?? []).flatMap((e) => e.fields)]) assert.equal(!!f.secret, SECRETS.has(f.key), f.key)
  }
})

test('which form a saved item opens in, and where each kind is saved', () => {
  assert.equal(kindOf('login', {}), 'login')
  assert.equal(kindOf('agent', {}), 'login')
  assert.equal(kindOf('card', {}), 'card')
  assert.equal(kindOf('insurance', {}), 'insurance')
  assert.equal(kindOf('personal', { address_line1: '1 Main St' }), 'address')
  assert.equal(kindOf('personal', { phone: '+12025550111' }), 'phone')
  assert.equal(kindOf('personal', { name: 'Mum', phone: '+12025550111', address_line1: '1 Main St' }), 'personal')
  assert.deepEqual(Object.keys(SECTION_OF).sort(), Object.keys(FORMS).sort())
  for (const kind of Object.keys(NEEDED) as Kind[]) for (const k of NEEDED[kind]) assert.ok([...FORMS[kind].fields, ...(FORMS[kind].extras ?? []).flatMap((e) => e.fields)].some((f) => f.key === k), `${kind} needs ${k}, which its form has`)
})

test('Save waits for what is needed, and a secret already saved counts as filled', () => {
  assert.equal(readyToSave('login', { label: 'Gmail' }), false)
  assert.equal(readyToSave('login', { label: 'Gmail', password: 'x' }), true)
  assert.equal(readyToSave('login', { label: 'Gmail', password: '  ' }), false)
  const editing = { label: 'Gmail', sites: ['gmail.com'], fields: { username: 'asha' }, kept: ['password', 'totp_secret'] }
  assert.equal(readyToSave('login', { label: 'Gmail' }, editing), true)
  assert.equal(readyToSave('login', { label: '' }, editing), false)
})

test("a saved secret shows as dots, a card as its last four, and what an item already has starts open", () => {
  const card = { label: 'Visa', sites: [], fields: {}, kept: ['number', 'cvv'], last4: '4242' }
  assert.equal(keptHint('number', card, '1234 5678 9012 3456'), '•••• •••• •••• 4242')
  assert.equal(keptHint('cvv', card), KEPT)
  assert.equal(keptHint('zip', card, 'ZIP'), 'ZIP')
  assert.equal(keptHint('number', undefined, '1234 5678 9012 3456'), '1234 5678 9012 3456')
  assert.deepEqual(openExtras({ label: 'Gmail', sites: ['gmail.com'], fields: {}, kept: ['password', 'totp_secret'] }), ['sites', 'totp'])
  assert.deepEqual(openExtras({ label: 'Mum', sites: [], fields: { name: 'M', phone: '+1', address_line1: '1 Main St' }, kept: [] }), ['phone', 'address'])
  assert.deepEqual(openExtras(undefined), [])
})

test('what is sent: the name, the websites as a list, and the rest as typed', () => {
  assert.deepEqual(toSave({ label: 'Amazon', sites: 'amazon.com, amazon.in  smile.amazon.com', username: 'asha', password: 'x' }), { label: 'Amazon', sites: ['amazon.com', 'amazon.in', 'smile.amazon.com'], fields: { username: 'asha', password: 'x' } })
  assert.deepEqual(toSave({}), { label: '', sites: [], fields: {} })
})
