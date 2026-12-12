process.env.IMPULSE_TYPING_DELAY ??= '0' // no typing pauses in tests
process.env.IMPULSE_DEBOUNCE_MS ??= '0' // no wait for more messages in tests
// A scenario checks what Impulse does, not what a person may spend in a day: past the allowance replies slow down,
// and at the stop they wait for tomorrow. One dear run (a flight search has cost over a dollar) would fail on that.
process.env.IMPULSE_DAILY_ALLOWANCE_USD ??= '100'
process.env.IMPULSE_DAILY_STOP_USD ??= '100'
// Scenarios run in their own database, so unit tests running at the same time cannot wipe it: the one at
// SCENARIO_DATABASE_URL, or else one named after this checkout's own test database (impulse_test_scenarios beside
// impulse_test). Each worktree has a test database of its own, so each gets scenarios of its own too, and one
// branch's migrations never reach another's. Import before anything that touches the database.
import { readyDatabase, scenarioUrl } from './ready.ts'

const base = process.env.TEST_DATABASE_URL ?? ''
const url = process.env.SCENARIO_DATABASE_URL ?? scenarioUrl(base)
// Set before the wait below: the modules imported after this one are loaded while it waits, and they read it.
process.env.TEST_DATABASE_URL = url
// That database outlives a run, so it is brought to this code's schema before the script that imported this runs.
if (base && !base.includes('REPLACE_ME')) await readyDatabase(url, base)
