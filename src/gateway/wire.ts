// The inbound job: every webhook's events are stored as one (intake.ts) and run by any copy's worker.
import { onJob } from '../worker.ts'
import { runInbound } from './intake.ts'

onJob('inbound', runInbound)
