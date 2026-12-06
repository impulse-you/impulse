// What Impulse comes to know of a person over time, as jobs and passes: the nightly day job (day.ts), the
// profile's rewrites (profile.ts) and habits written once their batched answer comes (patterns.ts).
import { onJob, onTick } from '../worker.ts'
import { DAY_JOB, DAY_PASS_MS, dayJob, queueDayJobs } from './day.ts'
import { PROFILE_JOB, PROFILE_PASS_MS, PROFILE_WRITTEN, profileJob, profileWritten, queueProfileJobs } from './profile.ts'
import { PATTERNS_WRITTEN, patternsWritten } from './patterns.ts'

// Each person's night, a batch a minute: the pass marks them in the same statement that queues their job.
onTick('day', DAY_PASS_MS, () => queueDayJobs())
onJob(DAY_JOB, dayJob)
// Profiles due to be written again, a batch every few minutes; each rewrite goes out through decideLater.
onTick('profiles', PROFILE_PASS_MS, () => queueProfileJobs())
onJob(PROFILE_JOB, profileJob)
onJob(PROFILE_WRITTEN, profileWritten)
// Habits asked for through a batch (patterns.ts askPatterns) are written when their answer comes.
onJob(PATTERNS_WRITTEN, patternsWritten)
