import type { Me } from './api'

export type Currency = NonNullable<Me['user']['currency']>

/** An amount as the person writes their own currency: "₹5,000" (grouped in lakhs), "€200", "$1,000". */
export function shownMoney(amount: number, c: Currency): string {
  return `${c.symbol}${amount.toLocaleString(c.code === 'INR' ? 'en-IN' : 'en')}`
}
