// The batch pass (batch.ts): on the leading copy every five minutes, it collects the Message Batches that have
// ended and sends the calls that wait. With nothing open it is one indexed read.
import { onTick } from '../ticks.ts'
import { BATCH_PASS_MS, batchPass } from './batch.ts'

onTick('batch-calls', BATCH_PASS_MS, () => batchPass())
