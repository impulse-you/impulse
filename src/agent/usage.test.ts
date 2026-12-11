// Production sets no IMPULSE_DAILY_ALLOWANCE_USD, so the default here is what each person really gets in a day.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dailyAllowanceUsd, dailyStopUsd } from './usage.ts'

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

test('replies stop for the day at four dollars unless the variable says otherwise, and never below the allowance', () => {
  const saved = { allowance: process.env.IMPULSE_DAILY_ALLOWANCE_USD, stop: process.env.IMPULSE_DAILY_STOP_USD }
  try {
    delete process.env.IMPULSE_DAILY_ALLOWANCE_USD
    delete process.env.IMPULSE_DAILY_STOP_USD
    assert.equal(dailyStopUsd(), 4)
    process.env.IMPULSE_DAILY_STOP_USD = '10'
    assert.equal(dailyStopUsd(), 10)
    // Set under the allowance, replies stop where they would have slowed: there is no stop before the slowing.
    process.env.IMPULSE_DAILY_STOP_USD = '1'
    assert.equal(dailyStopUsd(), 2)
    delete process.env.IMPULSE_DAILY_STOP_USD
    process.env.IMPULSE_DAILY_ALLOWANCE_USD = '5'
    assert.equal(dailyStopUsd(), 5)
  } finally {
    for (const [k, v] of [['IMPULSE_DAILY_ALLOWANCE_USD', saved.allowance], ['IMPULSE_DAILY_STOP_USD', saved.stop]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v)
  }
})
