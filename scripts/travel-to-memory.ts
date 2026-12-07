// Turns the travel items kept in the vault before it lost its Travel section (owner's decision, 2026-12-07) into
// what Impulse remembers, then removes them. A seat, a meal, the airlines and where they like to stay become
// preferences, as Instinct keeps them. A passport, loyalty or known traveller number is not carried over: it is
// looked up at booking time from then on. Safe to run again: a second run finds nothing. With --dry-run it only
// counts. It prints counts only, never what an item held.
// Usage: node --env-file=.env scripts/travel-to-memory.ts [--dry-run]
import { closeDb, q } from '../src/db/pool.ts'
import { memory } from '../src/db/repo.ts'
import { unseal } from '../src/vault/kms.ts'

/** What one traveller's preferences say, as notes in the person's own terms. */
function notesFor(label: string, f: Record<string, string>): Array<{ kind: string; subject: string; text: string }> {
  const mine = label.trim().toLowerCase() === 'me' || !label.trim()
  const said = (v: string | undefined) => (v && !/^(any|no preference|none|don'?t mind|either)$/i.test(v.trim()) ? v.trim() : undefined)
  const seat = said(f.seat)
  const out: Array<[string, string, string]> = []
  if (seat) out.push(['flights', `Prefers ${seat.toLowerCase().replace(/\s*seats?$/, '')} seats`, `prefers ${seat.toLowerCase().replace(/\s*seats?$/, '')} seats`])
  if (said(f.meal)) out.push(['flights', `Prefers ${f.meal!.trim()} meals on flights`, `prefers ${f.meal!.trim()} meals on flights`])
  if (said(f.airlines)) out.push(['flights', `Prefers flying with ${f.airlines!.trim()}`, `prefers flying with ${f.airlines!.trim()}`])
  if (said(f.hotel_areas)) out.push(['stays', `Likes to stay ${f.hotel_areas!.trim()}`, `likes to stay ${f.hotel_areas!.trim()}`])
  // Their own preferences are theirs; someone they book for is remembered as that person.
  return out.map(([subject, own, other]) => (mine ? { kind: 'preference', subject, text: own } : { kind: 'person', subject: label.trim(), text: `${label.trim()} ${other}` }))
}

export async function travelToMemory(o: { dryRun?: boolean } = {}): Promise<{ items: number; notes: number }> {
  const rows = await q<{ id: string; user_id: string; label: string; sealed: Buffer }>(`SELECT id, user_id, label, sealed FROM vault_items WHERE section = 'travel' ORDER BY created_at`)
  let notes = 0
  for (const r of rows) {
    const fields = await unseal<Record<string, string>>(r.sealed, `vault:${r.user_id}:${r.id}`)
    const kept = notesFor(r.label, fields)
    notes += kept.length
    if (o.dryRun) continue
    // What they told Impulse themselves, so it is kept as said.
    for (const n of kept) await memory.keep(r.user_id, n.kind, n.text, n.subject, 'said')
    await q(`DELETE FROM vault_items WHERE id = $1 AND user_id = $2`, [r.id, r.user_id])
  }
  return { items: rows.length, notes }
}

if (import.meta.main) {
  const dryRun = process.argv.includes('--dry-run')
  try {
    const out = await travelToMemory({ dryRun })
    console.log(`${dryRun ? 'Would turn' : 'Turned'} ${out.items} travel item(s) into ${out.notes} note(s).`)
  } catch (e) {
    console.error(String(e instanceof Error ? e.message : e))
    process.exitCode = 1
  } finally {
    await closeDb()
  }
}
