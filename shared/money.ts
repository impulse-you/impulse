// Money as Impulse reads and shows it: which currency an amount is in, how much it is, and the person's own
// currency. A total counts towards a limit only when it is clearly in the limit's currency, so one country's
// dollar is never taken for another's and a page in two currencies reads as nothing. Uses nothing but Intl.

export interface CurrencyInfo {
  code: string
  /** As the currency's own people write it: "₹", "$", "€". */
  symbol: string
  /** In words, for a sentence: "Indian rupees", "euros". */
  name: string
  /** The highest per-purchase limit that can be set in it, about a thousand US dollars. */
  max: number
}

// The currency of each country Impulse offers spending without asking in, with the highest no-ask limit there.
// A country missing here always asks first.
const MAX: Record<string, number> = {
  USD: 1_000, EUR: 1_000, GBP: 1_000, CHF: 1_000, INR: 100_000, AUD: 1_500, CAD: 1_500, NZD: 1_500, SGD: 1_500,
  HKD: 8_000, JPY: 150_000, CNY: 7_000, AED: 4_000, SAR: 4_000, MXN: 20_000, BRL: 5_000, ZAR: 20_000, SEK: 10_000,
  NOK: 10_000, DKK: 7_000, PLN: 4_000, CZK: 25_000, HUF: 400_000, RON: 5_000, THB: 35_000, MYR: 5_000, PHP: 60_000,
  IDR: 15_000_000, VND: 25_000_000, KRW: 1_500_000, ILS: 4_000, TRY: 40_000, NGN: 1_500_000, KES: 130_000,
  PKR: 300_000, BDT: 120_000, LKR: 300_000, NPR: 130_000, EGP: 50_000,
}
const EURO = ['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK']
const COUNTRY: Record<string, string> = {
  ...Object.fromEntries(EURO.map((c) => [c, 'EUR'])),
  US: 'USD', IN: 'INR', GB: 'GBP', CH: 'CHF', AU: 'AUD', CA: 'CAD', NZ: 'NZD', SG: 'SGD', HK: 'HKD', JP: 'JPY', CN: 'CNY',
  AE: 'AED', SA: 'SAR', MX: 'MXN', BR: 'BRL', ZA: 'ZAR', SE: 'SEK', NO: 'NOK', DK: 'DKK', PL: 'PLN', CZ: 'CZK',
  HU: 'HUF', RO: 'RON', TH: 'THB', MY: 'MYR', PH: 'PHP', ID: 'IDR', VN: 'VND', KR: 'KRW', IL: 'ILS', TR: 'TRY',
  NG: 'NGN', KE: 'KES', PK: 'PKR', BD: 'BDT', LK: 'LKR', NP: 'NPR', EG: 'EGP',
}

/** The currency a country pays in, when Impulse offers spending without asking there. */
export function currencyOfCountry(country: string | null | undefined): string | undefined {
  return country ? COUNTRY[country.toUpperCase()] : undefined
}

/**
 * The currency a person's no-ask limit is in. A limit set before currencies were stored keeps the meaning it had
 * then: rupees in India, dollars everywhere else.
 */
export function limitCurrency(u: { country?: string | null; autopayCurrency?: string | null }): string {
  return u.autopayCurrency ?? (u.country === 'IN' ? 'INR' : 'USD')
}

// Grouped as the currency's own people group it: lakhs for rupees.
const locale = (code: string) => (code === 'INR' ? 'en-IN' : 'en')
const part = (code: string, display: 'narrowSymbol' | 'name', n: number) =>
  new Intl.NumberFormat('en', { style: 'currency', currency: code, currencyDisplay: display }).formatToParts(n).find((p) => p.type === 'currency')?.value ?? code

export function currencyInfo(code: string): CurrencyInfo {
  return { code, symbol: part(code, 'narrowSymbol', 1), name: part(code, 'name', 2), max: MAX[code] ?? 0 }
}

/** "₹1,00,000", "$1,000", "€95.50": in whole units unless there are cents to show. */
export function formatMoney(amount: number, code: string): string {
  const whole = Number.isInteger(amount)
  return new Intl.NumberFormat(locale(code), { style: 'currency', currency: code, currencyDisplay: 'narrowSymbol', ...(whole ? { maximumFractionDigits: 0 } : {}) }).format(amount)
}

// ---- Reading amounts -------------------------------------------------------------

/**
 * Signs written beside an amount, and the currency each names. Longer ones come first, so "A$" is never read as
 * "$". "$" and "¥" alone are shared by several currencies, so they name one only for a person who pays in one
 * of them (see `resolve`).
 */
const MARKS: Array<[string, string]> = [
  ['US$', 'USD'], ['AU$', 'AUD'], ['A$', 'AUD'], ['CA$', 'CAD'], ['C$', 'CAD'], ['NZ$', 'NZD'], ['SG$', 'SGD'], ['S$', 'SGD'],
  ['HK$', 'HKD'], ['MX$', 'MXN'], ['R$', 'BRL'], ['CN¥', 'CNY'], ['JP¥', 'JPY'], ['₹', 'INR'], ['Rs.', 'INR'], ['Rs', 'INR'],
  ['RS.', 'INR'], ['RS', 'INR'], ['rs.', 'INR'], ['€', 'EUR'], ['£', 'GBP'], ['฿', 'THB'], ['₩', 'KRW'], ['₦', 'NGN'], ['₱', 'PHP'],
  ['₪', 'ILS'], ['₺', 'TRY'], ['₫', 'VND'], ['zł', 'PLN'], ['円', 'JPY'], ['元', 'CNY'], ['$', '$'], ['¥', '¥'],
]
const NAMED = new Map(MARKS)
// The engine's own list where it has one. The phone's JavaScript engine (Hermes) has no Intl.supportedValuesOf, so it
// takes this copy of ISO 4217 as Node lists it (2026-12-15); the test holds the two equal where both exist.
export const ISO_CURRENCIES = 'AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CLP CNY COP CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD UYU UZS VES VND VUV WST XAF XCD XCG XDR XOF XPF XSU YER ZAR ZMW ZWG ZWL'
const CODES: ReadonlySet<string> = new Set(typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : ISO_CURRENCIES.split(' '))
const DOLLARS = new Set(['USD', 'AUD', 'CAD', 'NZD', 'SGD', 'HKD', 'MXN'])
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// A sign is never the end of a word ("pairs" holds no rupees), and a code is three capitals standing alone.
const MARK = `(?<![A-Za-z])(?:${MARKS.map(([m]) => escape(m)).join('|')})|(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])`
// Digits with the separators people group them by: "1,00,000", "1.234,56", "1 234" with a narrow space.
const NUM = String.raw`\d+(?:[.,'  ]\d+)*`
// A sign before a number belongs to it, so one written after a number counts only when no number follows it:
// in "2 ₹110" the rupees are 110, not 2.
const MONEY = new RegExp(`(${MARK})\\s?(${NUM})|(${NUM})\\s?(${MARK})(?!\\s?\\d)`, 'g')

/** A shared sign names the person's own currency when theirs is one of those it is shared by. */
function resolve(mark: string, own?: string): string | undefined {
  const named = NAMED.get(mark) ?? (CODES.has(mark) ? mark : undefined)
  if (named === '$') return own && DOLLARS.has(own) ? own : '$'
  if (named === '¥') return own === 'JPY' || own === 'CNY' ? own : '¥'
  return named
}

/**
 * "1,234.56", "1.234,56", "1,00,000" and "28,40" as numbers. The last separator is the decimal point when it is the
 * only one of its kind and has one or two digits after it, or when both kinds are used; otherwise every separator
 * groups thousands, so a number that reads two ways reads as the larger.
 */
function numberOf(s: string): number {
  const t = s.replace(/['  ]/g, '')
  const at = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'))
  if (at < 0) return Number(t)
  const sep = t[at]!
  const decimal = (t.includes(',') && t.includes('.')) || (t.split(sep).length === 2 && t.length - at - 1 <= 2)
  return decimal ? Number(`${t.slice(0, at).replace(/[.,]/g, '')}.${t.slice(at + 1)}`) : Number(t.replace(/[.,]/g, ''))
}

/**
 * Every amount written with a currency in a text, in order. `own` is the person's currency, which a bare "$" or
 * "¥" is taken to be when it can be; otherwise those read as "$" and "¥", which match no limit.
 */
export function moneyIn(text: string, own?: string): Array<{ currency: string; amount: number }> {
  const out: Array<{ currency: string; amount: number }> = []
  for (const m of text.matchAll(MONEY)) {
    const currency = resolve(m[1] ?? m[4]!, own)
    const amount = numberOf(m[2] ?? m[3]!)
    if (currency && Number.isFinite(amount)) out.push({ currency, amount })
  }
  return out
}

/** The amount of a total like "₹412 incl. delivery", only when every amount in it is in one currency. */
export function priceOf(text: string, own?: string): { currency: string; amount: number } | undefined {
  const all = moneyIn(text, own)
  if (!all.length || new Set(all.map((m) => m.currency)).size > 1) return undefined
  return all[0]
}
