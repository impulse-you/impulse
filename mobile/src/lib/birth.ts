// A date of birth typed as three numbers. The three fields have their own names (Day, Month, Year) so no one has
// to guess whether 03/04 is March or April, which differs by country.

/** The date as the server takes it (YYYY-MM-DD), or nothing when the three do not make a real day. */
export function birthDate(day: string, month: string, year: string): string | undefined {
  const d = Number(day), m = Number(month), y = Number(year)
  if (!/^\d{1,2}$/.test(day.trim()) || !/^\d{1,2}$/.test(month.trim()) || !/^\d{4}$/.test(year.trim())) return undefined
  const date = new Date(Date.UTC(y, m - 1, d))
  // A day that does not exist (31 April) rolls over into another month: then it is not the day that was typed.
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return undefined
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
