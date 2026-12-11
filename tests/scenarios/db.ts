process.env.IMPULSE_TYPING_DELAY ??= '0' // no typing pauses in tests
process.env.IMPULSE_DEBOUNCE_MS ??= '0' // no wait for more messages in tests
// Scenarios run in their own database (SCENARIO_DATABASE_URL, default
// impulse_scenarios), so unit tests running at the same
// time cannot wipe it. Import before anything that touches the database.
import { readyDatabase } from './ready.ts'

const base = process.env.TEST_DATABASE_URL ?? ''
const url = process.env.SCENARIO_DATABASE_URL ?? base.replace(/\/[^/]+$/, '/impulse_scenarios')
// Set before the wait below: the modules imported after this one are loaded while it waits, and they read it.
process.env.TEST_DATABASE_URL = url
// That database outlives a run, so it is brought to this code's schema before the script that imported this runs.
if (base && !base.includes('REPLACE_ME')) await readyDatabase(url, base)
