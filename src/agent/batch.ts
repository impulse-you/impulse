// Model calls no one is waiting on, made through Anthropic's Message Batches API at half price, with the same model
// and the same request as decide (claude.ts decideLater stores them; this module sends and collects them).
//
// A call is a batch_calls row: "waiting" until it is sent, "sent" while its batch runs, "done" once its answer (or
// its last error) is stored and the job that takes the answer is queued. The leading copy runs one pass every five
// minutes (batchwire.ts): it sends what waits as one Message Batch, and collects the batches that have ended.
// Nothing can tell us a batch has ended, so open batches are asked about each pass; with none open, the pass is one
// read of the start of the batch_calls_open index and makes no API call.
//
// Sent once, delivered once, never stuck:
// - Sending claims rows with a token of its own in batch_id while they are still "waiting" (and sent_at, the time
//   of the claim), creates the batch, and only then marks the rows "sent" with the batch's id, where the token is
//   still theirs. A copy that dies between creating the batch and recording it leaves the rows "waiting" under its
//   token: after CLAIM_LEASE_MIN they are claimed again and sent in a new batch. The first batch's id was never
//   written, so it is never collected, and its answers never reach a handler: the worst a crash costs is that
//   batch's tokens, never a call lost or delivered twice. A create that fails lets its rows go at once, for the
//   same reason.
// - Collecting settles each answer in one transaction with the row locked and still "sent" in that very batch:
//   the row becomes "done" and the `then` job is queued with an id taken from the row's id. A second run, or a
//   second copy, finds the row done and does nothing.
// - A call that errored, expired, was cancelled, was refused, was cut off or did not parse is sent again, up to
//   MAX_TRIES in all, then marked done with its error and reported to the owner. A batch has ended within 24 hours
//   (the API expires what it has not run by then), so a call is never left out.
// - Once a batch's calls are all settled, the batch is deleted from the API: its answers are kept here.
import Anthropic from '@anthropic-ai/sdk'
import { randomUUID } from 'node:crypto'
import { one, q, tx } from '../db/pool.ts'
import type { Querier } from '../db/repo.ts'
import { BULK, spend } from '../db/repo.ts'
import { Counter } from '../metrics.ts'
import { queueOrRun } from '../runnow.ts'
import { anthropic, batchCostOf, checkCap, decisionParams, readDecision, SpendCapReached, type DecisionRequest } from './claude.ts'

/** How often the pass runs on the leading copy. */
export const BATCH_PASS_MS = 5 * 60_000
/**
 * Calls sent in one Message Batch at most (the API takes up to 100,000 requests or 256 MB). A version raised for
 * a deep-read step makes tens of calls for every account at once, so a pass must carry many: 2,000 a batch and
 * twenty batches collected a pass is 40,000 calls each five minutes, and the byte limit keeps a batch's size.
 */
export const sendBatchSize = () => Number(process.env.IMPULSE_BATCH_SIZE) || 2_000
/** The most one batch's requests may weigh, well inside the API's 256 MB. */
export const maxBatchBytes = () => Number(process.env.IMPULSE_BATCH_MAX_BYTES) || 128 * 1024 * 1024
/** Open batches asked about in one pass, oldest first. */
export const COLLECT_BATCHES = 20
/** Tries a call gets, the first included, before it is given up and reported. */
export const MAX_TRIES = 3
/** How long a claim to send holds rows before another pass may take them (one that died after claiming). */
export const CLAIM_LEASE_MIN = 15
/** Each call to the Batches API gives up after this, with a couple of retries (the SDK's backoff and retry-after). */
const CALL = { timeout: 60_000, maxRetries: 2 }
/**
 * Making a batch is never retried in place: a retry after a timeout could make a second batch, paid for and never
 * collected. The next pass is its retry. Its time allows for sending up to MAX_BATCH_BYTES.
 */
const CREATE = { timeout: 3 * 60_000, maxRetries: 0 }
/** Reading a batch's results streams one line per call: more time, as a batch can be large. */
const RESULTS = { timeout: 5 * 60_000, maxRetries: 2 }

export const batchCallsTotal = new Counter('impulse_batch_calls_total', 'Model calls through the Message Batches API, by what happened: sent, done, retried (errored, expired, cancelled, refused or cut off, and sent again), failed (given up after its tries and reported) or forgotten (the person asked for their data to be deleted while it was out).')

interface Row {
  id: string
  user_id: string | null
  purpose: string
  request: DecisionRequest & { tries?: number }
  then_kind: string
  then_payload: Record<string, unknown>
}

/**
 * A group of calls answered together (claude.ts decideAllLater): row ids are `<group>_<i>`, a valid custom_id, so
 * the group's rows are found by primary key; each row's then_payload carries the group's size under this key.
 */
const GROUP = 'batchGroup'
const groupOf = (id: string) => (id.includes('_') ? id.slice(0, id.lastIndexOf('_')) : undefined)
const groupIds = (group: string, of: number) => Array.from({ length: of }, (_, i) => `${group}_${i}`)

/** Stores calls answered together: their `then` job runs once, when every one has its answer or has failed for good. */
export async function storeGroup(o: { userId: string | null; group: string; asks: Array<{ purpose: string; request: DecisionRequest }>; then: string; payload: Record<string, unknown> }): Promise<void> {
  const ids = groupIds(o.group, o.asks.length)
  const payload = JSON.stringify({ ...o.payload, [GROUP]: { id: o.group, of: o.asks.length } })
  await q(
    `INSERT INTO batch_calls (id, user_id, purpose, request, then_kind, then_payload)
     SELECT id, $2, purpose, request, $3, $4::jsonb FROM unnest($1::text[], $5::text[], $6::jsonb[]) AS a(id, purpose, request)`,
    [ids, o.userId, o.then, payload, o.asks.map((a) => a.purpose), o.asks.map((a) => JSON.stringify(a.request))],
  )
}

/**
 * What then_kind says of a call forgotten at the person's request while its batch was out (forgetCalls). It names
 * no job: collecting it stores nothing and queues nothing.
 */
export const FORGOTTEN = 'forgotten'

/**
 * Forgets a person's calls (all of them, or those whose job is one of `kinds`), for the account erase and "Delete
 * imported data". A call not sent yet, or done, is deleted. One already sent cannot be taken back from its batch,
 * and deleting its row would leave that batch never collected, so the provider's copy of what it held would stay
 * there for weeks. So it is scrubbed instead: no person, no input (only the model, for the price), no payload, and
 * marked FORGOTTEN. The pass then collects its batch as usual, keeps nothing of its answer, and deletes the batch at
 * the API once all of it is settled.
 */
export async function forgetCalls(userId: string, kinds?: string[]): Promise<void> {
  const only = kinds ? ' AND then_kind = ANY($2)' : ''
  const args: unknown[] = kinds ? [userId, kinds] : [userId]
  // Served by batch_calls_user.
  await q(`UPDATE batch_calls SET user_id = NULL, request = jsonb_build_object('model', request->'model'), then_kind = '${FORGOTTEN}', then_payload = '{}'::jsonb, result = NULL, error = NULL
    WHERE user_id = $1 AND state = 'sent'${only}`, args)
  await q(`DELETE FROM batch_calls WHERE user_id = $1${only}`, args)
}

/** Stores one call to be sent in the next batch (claude.ts decideLater). */
export async function store(o: { userId: string | null; purpose: string; request: DecisionRequest; then: string; payload: Record<string, unknown> }): Promise<string> {
  const [r] = await q<{ id: string }>(
    `INSERT INTO batch_calls (id, user_id, purpose, request, then_kind, then_payload) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [randomUUID(), o.userId, o.purpose, JSON.stringify(o.request), o.then, JSON.stringify(o.payload)],
  )
  return r!.id
}

/**
 * Sends one batch of waiting calls, oldest first. Returns how many it sent. Nothing is claimed while a spending cap
 * is reached: the calls wait, and go once it resets or is raised.
 */
export async function sendBatch(limit = sendBatchSize()): Promise<number> {
  try {
    await checkCap()
  } catch (err) {
    if (err instanceof SpendCapReached) return 0
    throw err
  }
  const token = `claim:${randomUUID()}`
  // Served by batch_calls_open (state, created_at): the oldest waiting calls. A claim younger than the lease is
  // another pass's, still at work; an older one is a pass that died, and its rows are taken again.
  const rows = await q<Row>(
    `UPDATE batch_calls SET batch_id = $1, sent_at = now()
     WHERE id IN (
       SELECT id FROM batch_calls
       WHERE state = 'waiting' AND done_at IS NULL AND (batch_id IS NULL OR sent_at < now() - make_interval(mins => $3))
       ORDER BY created_at LIMIT $2 FOR UPDATE SKIP LOCKED)
     RETURNING id, user_id, purpose, request, then_kind, then_payload`,
    [token, limit, CLAIM_LEASE_MIN],
  )
  if (!rows.length) return 0
  const requests: Anthropic.Messages.BatchCreateParams.Request[] = []
  let bytes = 0
  for (const r of rows) {
    const params = decisionParams(r.request)
    bytes += JSON.stringify(params).length
    // The first always goes, however large: a call bigger than a batch can hold fails in its batch, and is reported.
    if (requests.length && bytes > maxBatchBytes()) break
    requests.push({ custom_id: r.id, params })
  }
  const left = rows.slice(requests.length).map((r) => r.id)
  if (left.length) await q(`UPDATE batch_calls SET batch_id = NULL, sent_at = NULL WHERE id = ANY($1) AND batch_id = $2`, [left, token])
  let batch: Anthropic.Messages.MessageBatch
  try {
    batch = await anthropic().messages.batches.create({ requests }, CREATE)
  } catch (err) {
    // Not made, or not known to be: the rows go back at once. A batch made all the same is never collected (above).
    await q(`UPDATE batch_calls SET batch_id = NULL, sent_at = NULL WHERE batch_id = $1 AND state = 'waiting'`, [token])
    throw err
  }
  const sent = await q(`UPDATE batch_calls SET state = 'sent', batch_id = $2, sent_at = now() WHERE batch_id = $1 AND state = 'waiting' RETURNING id`, [token, batch.id])
  batchCallsTotal.inc({ result: 'sent' }, sent.length)
  return sent.length
}

/** What became of one call in its batch. */
type Outcome = { result: unknown } | { error: string }

function outcomeOf(purpose: string, r: Anthropic.Messages.MessageBatchResult): Outcome {
  if (r.type === 'succeeded') {
    try {
      return { result: readDecision(purpose, r.message) }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }
  if (r.type === 'errored') return { error: `${purpose}: errored in its batch (${r.error.error.type}: ${r.error.error.message})` }
  return { error: `${purpose}: ${r.type} in its batch` }
}

/**
 * Settles one call of `batchId` with what the batch said of it, once: the answer stored and its job queued in the
 * same transaction, or the error stored and the call sent again or given up. Returns false when it was already
 * settled (an earlier run, or another copy).
 */
async function settle(batchId: string, id: string, said: Anthropic.Messages.MessageBatchResult | undefined): Promise<boolean> {
  const out = await tx(async (c) => {
    // A group's calls are settled one at a time, so exactly one of them sees the group complete and queues its job.
    const group = groupOf(id)
    if (group) await c.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`batch-group:${group}`])
    const { rows: [row] } = await c.query<Row>(`SELECT id, user_id, purpose, request, then_kind, then_payload FROM batch_calls WHERE id = $1 AND batch_id = $2 AND state = 'sent' FOR UPDATE`, [id, batchId])
    if (!row) return undefined
    // Forgotten while out: settled with nothing kept and nothing queued, whatever came back.
    if (row.then_kind === FORGOTTEN) {
      await c.query(`UPDATE batch_calls SET state = 'done', done_at = now() WHERE id = $1`, [id])
      return { row, done: 'forgotten' as const }
    }
    const o: Outcome = said ? outcomeOf(row.purpose, said) : { error: `${row.purpose}: missing from its batch's results` }
    if ('result' in o) {
      await c.query(`UPDATE batch_calls SET state = 'done', result = $2, error = NULL, done_at = now() WHERE id = $1`, [id, JSON.stringify(o.result)])
      // Bulk: no one is waiting on it, and a batch can bring thousands at once.
      if (group) await groupDone(c, group, row)
      else await queueOrRun(row.then_kind, row.user_id, { ...row.then_payload, result: o.result }, { id: `batch:${row.id}`, c, priority: BULK })
      return { row, done: 'done' as const }
    }
    const tries = (row.request.tries ?? 0) + 1
    if (tries >= MAX_TRIES) {
      await c.query(`UPDATE batch_calls SET state = 'done', error = $2, done_at = now(), request = jsonb_set(request, '{tries}', to_jsonb($3::int)) WHERE id = $1`, [id, o.error, tries])
      // In a group, a call given up still counts as answered: the handler is told it has none, and decides.
      if (group) await groupDone(c, group, row)
      return { row, done: 'failed' as const, error: o.error }
    }
    await c.query(`UPDATE batch_calls SET state = 'waiting', batch_id = NULL, sent_at = NULL, error = $2, request = jsonb_set(request, '{tries}', to_jsonb($3::int)) WHERE id = $1`, [id, o.error, tries])
    return { row, done: 'retried' as const, error: o.error }
  })
  if (!out) return false
  batchCallsTotal.inc({ result: out.done })
  // Paid for once, by whoever settled it: a refused or cut-off answer costs its tokens all the same. Written after
  // the commit, so a settlement rolled back is never charged; a copy that dies in between leaves one call uncounted.
  if (said?.type === 'succeeded') {
    const u = said.message.usage
    // Priced by the model asked for, as decide does: the answer may name a dated version the price list lacks.
    const model = out.row.request.model
    await spend.add({ userId: out.row.user_id, model, purpose: out.row.purpose, inputTokens: u.input_tokens, outputTokens: u.output_tokens, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, usd: batchCostOf(model, u) })
  }
  if (out.done === 'failed') {
    console.error(`[batch] ${out.row.purpose} call ${out.row.id} given up after ${MAX_TRIES} tries: ${out.error}`)
    const { alertOwner } = await import('../safety/alerts.ts')
    const what = groupOf(out.row.id) ? `its ${out.row.then_kind} job runs without that answer` : `its ${out.row.then_kind} job did not run`
    await alertOwner(`batch-failed:${out.row.purpose}`, `A ${out.row.purpose} model call failed ${MAX_TRIES} times through the Message Batches API and was given up, so ${what}. The last error was ${out.error}`)
  }
  return true
}

/**
 * Once every call of a group is done (answered, or given up), queues the group's job once, with each call's answer
 * or error in the order asked. Runs inside the settling transaction, under the group's lock.
 */
async function groupDone(c: Querier, group: string, row: Row): Promise<void> {
  const { [GROUP]: g, ...payload } = row.then_payload as Record<string, unknown> & { [GROUP]: { of: number } }
  const ids = groupIds(group, g.of)
  const { rows } = await c.query<{ id: string; state: string; result: unknown; error: string | null }>(`SELECT id, state, result, error FROM batch_calls WHERE id = ANY($1)`, [ids])
  const by = new Map(rows.map((r) => [r.id, r]))
  if (ids.some((id) => by.get(id)?.state !== 'done')) return
  const answers = ids.map((id) => {
    const r = by.get(id)!
    return r.error === null ? { result: r.result } : { error: r.error }
  })
  await queueOrRun(row.then_kind, row.user_id, { ...payload, answers }, { id: `batch:${group}`, c, priority: BULK })
}

/**
 * Asks about each open batch, oldest first, and settles every call of each one that has ended. Returns how many
 * calls it settled. A batch the API no longer knows has its calls settled as errors (sent again or given up).
 */
export async function collect(): Promise<number> {
  // Served by batch_calls_open (state, created_at): only the calls sent and not done are read.
  const open = await q<{ batch_id: string }>(`SELECT batch_id FROM batch_calls WHERE state = 'sent' AND done_at IS NULL GROUP BY batch_id ORDER BY min(sent_at) LIMIT $1`, [COLLECT_BATCHES])
  let settled = 0
  for (const { batch_id: batchId } of open) {
    try {
      let ended = true
      try {
        ended = (await anthropic().messages.batches.retrieve(batchId, null, CALL)).processing_status === 'ended'
      } catch (err) {
        if (!(err instanceof Anthropic.NotFoundError)) throw err
        console.error(`[batch] batch ${batchId} is not known to the API: its calls are settled as errors`)
      }
      if (!ended) continue
      const seen = new Set<string>()
      try {
        for await (const item of await anthropic().messages.batches.results(batchId, undefined, RESULTS)) {
          seen.add(item.custom_id)
          if (await settle(batchId, item.custom_id, item.result)) settled++
        }
      } catch (err) {
        if (!(err instanceof Anthropic.NotFoundError)) throw err
      }
      // A call the results did not mention (or a batch gone) is not left "sent" for ever.
      const rest = await q<{ id: string }>(`SELECT id FROM batch_calls WHERE batch_id = $1 AND state = 'sent'`, [batchId])
      for (const { id } of rest) if (!seen.has(id) && (await settle(batchId, id, undefined))) settled++
      // Every answer is kept here now, so the API's copy (kept 29 days otherwise) is deleted: what people's calls
      // held, mail read for them among it, stays in their own Impulse and goes with their account.
      await anthropic().messages.batches.delete(batchId, null, CALL).catch((err) => {
        if (!(err instanceof Anthropic.NotFoundError)) console.error(`[batch] batch ${batchId} not deleted:`, String(err instanceof Error ? err.message : err).slice(0, 200))
      })
    } catch (err) {
      // One batch that cannot be read now does not hold up the others; it is asked about again next pass.
      console.error(`[batch] batch ${batchId} not collected:`, String(err instanceof Error ? err.message : err).slice(0, 200))
    }
  }
  return settled
}

/** The leading copy's pass: collect what has ended, then send what waits. With no call open, one indexed read. */
export async function batchPass(): Promise<{ settled: number; sent: number }> {
  if (!(await one(`SELECT 1 FROM batch_calls WHERE done_at IS NULL LIMIT 1`))) return { settled: 0, sent: 0 }
  // Collected first: calls an ended batch gave back for another try go in this pass's batch.
  const settled = await collect()
  const { drain } = await import('../passes.ts')
  const { queued: sent } = await drain('batch-calls', async (n) => {
    const k = await sendBatch(n)
    return { taken: k, queued: k }
  }, sendBatchSize())
  return { settled, sent }
}

/** How many calls are open (waiting or sent), and how long the oldest has waited: the gauge and the metric. */
export async function openCalls(now = Date.now()): Promise<{ count: number; oldestMs: number }> {
  // Served by batch_calls_open, which holds only the calls not done.
  const r = await one<{ n: number; oldest: Date | null }>(`SELECT count(*)::int AS n, min(created_at) AS oldest FROM batch_calls WHERE done_at IS NULL AND state IN ('waiting', 'sent')`)
  return { count: r?.n ?? 0, oldestMs: r?.oldest ? Math.max(0, now - new Date(r.oldest).getTime()) : 0 }
}
