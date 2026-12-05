// The process-wide E2B machines, backed by Postgres (registry) and R2
// (profiles), with each user's sandboxes leaving from their own country.
import { config, need } from '../config.ts'
import { E2BMachines } from './e2b.ts'
import { PgSandboxRegistry, users } from '../db/repo.ts'
import { R2ProfileStore } from '../storage/r2.ts'
import { homeCountry, proxyFor } from './egress.ts'
import { alertOwner } from '../safety/alerts.ts'
import { onTick } from '../ticks.ts'

let machines: E2BMachines | undefined

export function e2b(): E2BMachines {
  machines ??= new E2BMachines({
    apiKey: need('E2B_API_KEY'),
    registry: new PgSandboxRegistry(),
    profiles: config.r2.accessKeyId ? new R2ProfileStore() : undefined,
    // Website work fails for everyone while this lasts, and only the people who run Impulse can fix it (the
    // proxy account: its balance, its plan, its password).
    offline: () => void alertOwner('browser-offline', 'The cloud browser cannot get online: four addresses in a row reached nothing, so the proxy itself is failing (check its balance, plan and login). Every task that needs a website fails until it is back.').catch((e) => console.error('[browser] alert', e)),
    egress: async (userId, fresh, country, anyNetwork) => proxyFor(userId, country ?? homeCountry(await users.byId(userId)), undefined, fresh, anyNetwork),
  })
  return machines
}

export function setMachines(m: E2BMachines | undefined) {
  machines = m
}

/** Whether there are machines to reach: E2B is configured, or something stands in for it (tests). */
export const hasMachines = () => !!machines || !!config.e2bKey

// Orphaned sandboxes (E2BMachines.sweep) are killed by the leading copy every quarter of an hour, only where
// IMPULSE_SANDBOX_SWEEP is 1: production. Any other copy with the key (a preview, a developer's machine, a database
// copied from production with old pins) would judge production's sandboxes by a database that is not theirs.
onTick('sandboxes', 15 * 60_000, async () => {
  if (!config.e2bKey || process.env.IMPULSE_SANDBOX_SWEEP !== '1') return
  const { killed, spares, unknown } = await e2b().sweep(new PgSandboxRegistry())
  for (const k of killed) console.log(`[sandboxes] killed ${k.sandboxId} of ${k.userId}: ${k.why}`)
  for (const s of spares) console.log(`[sandboxes] ${s.userId} has a spare computer ${s.sandboxId}, kept for its files: not their pinned one`)
  if (unknown) console.log(`[sandboxes] left ${unknown} sandboxes of people this database does not know`)
})
