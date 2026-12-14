// Money as Impulse reads it: which currency a total is in, and how much. A total counts towards a limit only when
// it is clearly in the limit's own currency, so a dollar of one country is never taken for another's.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ISO_CURRENCIES, currencyInfo, currencyOfCountry, limitCurrency, moneyIn, priceOf } from '../src/money.ts'

test('a total is read in its own currency, by symbol or code, and anything unclear reads as nothing', () => {
  assert.deepEqual(priceOf('₹412 incl. delivery', 'INR'), { currency: 'INR', amount: 412 })
  assert.deepEqual(priceOf('Rs. 1,250', 'INR'), { currency: 'INR', amount: 1250 })
  assert.deepEqual(priceOf('INR 1,00,000', 'INR'), { currency: 'INR', amount: 100000 })
  assert.deepEqual(priceOf('€1.234,56', 'EUR'), { currency: 'EUR', amount: 1234.56 })
  assert.deepEqual(priceOf('28,40 €', 'EUR'), { currency: 'EUR', amount: 28.4 })
  assert.deepEqual(priceOf('£12.99', 'GBP'), { currency: 'GBP', amount: 12.99 })
  assert.deepEqual(priceOf('US$28.40', 'INR'), { currency: 'USD', amount: 28.4 })
  assert.deepEqual(priceOf('$28.40', 'USD'), { currency: 'USD', amount: 28.4 })
  assert.deepEqual(priceOf('A$45', 'USD'), { currency: 'AUD', amount: 45 }, 'A$ is not US$')
  assert.deepEqual(priceOf('C$45', 'USD'), { currency: 'CAD', amount: 45 })
  assert.deepEqual(priceOf('CA$45', 'USD'), { currency: 'CAD', amount: 45 })
  assert.deepEqual(priceOf('AUD 45', 'USD'), { currency: 'AUD', amount: 45 })
  assert.deepEqual(priceOf('$45', 'AUD'), { currency: 'AUD', amount: 45 }, 'a plain $ is the dollar of a person who pays in dollars')
  assert.deepEqual(priceOf('$45', 'INR'), { currency: '$', amount: 45 }, 'and to anyone else it names no one currency')
  assert.deepEqual(priceOf('THB 2,535', 'THB'), { currency: 'THB', amount: 2535 })
  assert.deepEqual(priceOf('฿2,535', 'INR'), { currency: 'THB', amount: 2535 })
  assert.equal(priceOf('$28.40 (about ₹2,400)', 'USD'), undefined, 'two currencies in one total')
  assert.equal(priceOf('2,535 baht', 'THB'), undefined, 'no symbol or code')
  assert.equal(priceOf('55', 'INR'), undefined)
  assert.equal(priceOf('4 pairs 120', 'INR'), undefined, '"rs" inside a word is not rupees')
  assert.equal(priceOf('MRP 120', 'INR'), undefined, 'three capitals that are no currency')
  assert.deepEqual(moneyIn('Subtotal ₹50. Delivery ₹5. Total ₹55', 'INR').map((m) => m.amount), [50, 5, 55])
})

test('the limit is kept in the currency of the person’s country, with a cap that fits that currency', () => {
  assert.equal(currencyOfCountry('IN'), 'INR')
  assert.equal(currencyOfCountry('US'), 'USD')
  assert.equal(currencyOfCountry('DE'), 'EUR')
  assert.equal(currencyOfCountry('GB'), 'GBP')
  assert.equal(currencyOfCountry('AU'), 'AUD')
  assert.equal(currencyOfCountry('AQ'), undefined)
  assert.equal(currencyOfCountry(null), undefined)
  assert.deepEqual(currencyInfo('INR'), { code: 'INR', symbol: '₹', name: 'Indian rupees', max: 100_000 })
  assert.deepEqual(currencyInfo('EUR'), { code: 'EUR', symbol: '€', name: 'euros', max: 1_000 })
  assert.equal(currencyInfo('USD').max, 1_000)
  assert.equal(currencyInfo('JPY').max, 150_000)
  // A limit set before currencies were stored keeps the meaning it had: rupees in India, dollars elsewhere.
  assert.equal(limitCurrency({ country: 'IN', autopayCurrency: null }), 'INR')
  assert.equal(limitCurrency({ country: 'DE', autopayCurrency: null }), 'USD')
  assert.equal(limitCurrency({ country: 'IN', autopayCurrency: 'EUR' }), 'EUR')
})

test('the phone keeps its own list of currency codes, the same as the engine’s where the engine has one', () => {
  assert.deepEqual(ISO_CURRENCIES.split(' ').sort(), [...Intl.supportedValuesOf('currency')].sort())
})
