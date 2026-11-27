// Which copy of the app this is. Railway runs one or more copies ("replicas") of the service and gives each
// its own id; locally there is one, named after the machine and process. No imports, so anything can use it.
import { hostname } from 'node:os'

/** This copy's id: stable for its life, different for every copy. */
export const REPLICA = process.env.RAILWAY_REPLICA_ID || `${hostname()}:${process.pid}`
/** When this copy started. */
export const STARTED_AT = Date.now()

/**
 * Set once this copy has been asked to stop (a deploy, or being removed when load falls). Work in progress
 * reads it to finish at its next safe point and hand over to another copy.
 */
export const leaving = { now: false }

