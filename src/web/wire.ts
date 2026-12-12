// Jobs the web side queues for itself. Kept apart from web/api.ts, which the agent's tools load while the worker
// module is still loading, so registering a job there would run before the worker's list of handlers exists.
import { TOPIC_NAMED, topicNamed } from '../chat/topics.ts'
import { onJob } from '../worker.ts'
import { eraseJob } from './account.ts'

// A deleted account whose erase failed in place is erased again here (account.ts).
onJob('erase_account', (job) => eraseJob(job.payload, job.attempts))
// A thread's name, once the batch has it (chat/topics.ts).
onJob(TOPIC_NAMED, topicNamed)
