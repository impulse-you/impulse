process.env.IMPULSE_TYPING_DELAY ??= '0' // no typing pauses in tests
process.env.IMPULSE_DEBOUNCE_MS ??= '0' // no wait for more messages in tests
// Scenarios run in their own database (SCENARIO_DATABASE_URL, default
// impulse_scenarios), so unit tests running at the same
// time cannot wipe it. Import before anything that touches the database.
const base = process.env.TEST_DATABASE_URL ?? ''
process.env.TEST_DATABASE_URL = process.env.SCENARIO_DATABASE_URL ?? base.replace(/\/[^/]+$/, '/impulse_scenarios')
