// The morning brief's jobs and passes (brief/brief.ts): overnight it is asked for at the batch price, the answer is
// made into docs and suggested tasks, and at the person's 08:00 it is said. Both passes run on the leading copy; the
// jobs run on every copy's workers.
import { onJob } from '../runnow.ts'
import { onTick } from '../ticks.ts'
import { makeBrief, prepareBrief, queueBriefs, sendBriefs, watchStuckBriefs, type BriefAnswer } from './brief.ts'

onJob('brief_prepare', async (job) => {
  if (job.userId) await prepareBrief(job.userId, new Date(Number((job.payload as { at?: unknown }).at) || Date.now()))
})
onJob('brief_prepared', async (job) => {
  await makeBrief(job.payload as { briefId: string; events?: string[]; deadlines?: string[]; result: BriefAnswer })
})
onTick('briefs-overnight', 5 * 60_000, () => queueBriefs())
onTick('briefs-morning', 60_000, () => sendBriefs())
onTick('briefs-stuck', 60 * 60_000, () => watchStuckBriefs())
