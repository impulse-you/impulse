// Production sets no IMPULSE_DAILY_ALLOWANCE_USD, so the default here is what each person really gets in a day.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dailyAllowanceUsd } from './usage.ts'

test('a person gets two dollars of model spend a day unless the variable says otherwise', () => {
  const saved = process.env.IMPULSE_DAILY_ALLOWANCE_USD
  try {
    delete process.env.IMPULSE_DAILY_ALLOWANCE_USD
    assert.equal(dailyAllowanceUsd(), 2)
    process.env.IMPULSE_DAILY_ALLOWANCE_USD = '7.5'
    assert.equal(dailyAllowanceUsd(), 7.5)
  } finally {
    if (saved === undefined) delete process.env.IMPULSE_DAILY_ALLOWANCE_USD
    else process.env.IMPULSE_DAILY_ALLOWANCE_USD = saved
  }
})
