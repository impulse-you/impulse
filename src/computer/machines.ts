// The process-wide E2B machines, backed by Postgres (registry) and R2
// (profiles), with each user's sandboxes leaving from their own country.
import { config, need } from '../config.ts'
import { E2BMachines } from './e2b.ts'
import { PgSandboxRegistry, users } from '../db/repo.ts'
import { R2ProfileStore } from '../storage/r2.ts'
import { homeCountry, proxyFor } from './egress.ts'

let machines: E2BMachines | undefined

export function e2b(): E2BMachines {
  machines ??= new E2BMachines({
    apiKey: need('E2B_API_KEY'),
    registry: new PgSandboxRegistry(),
    profiles: config.r2.accessKeyId ? new R2ProfileStore() : undefined,
    egress: async (userId, fresh, country, anyNetwork) => proxyFor(userId, country ?? homeCountry(await users.byId(userId)), undefined, fresh, anyNetwork),
  })
  return machines
}

export function setMachines(m: E2BMachines | undefined) {
  machines = m
}
