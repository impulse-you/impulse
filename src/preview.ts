// Whether this copy is a preview: a branch run against the live database beside the live copies on older code
// (runnow.ts says why it runs the new job kinds in place). Kept apart, with no imports, so the migration runner
// (db/migrations.ts) can ask it without loading the app.

/** A preview: asked to run the new job kinds in place, and running no workers of its own. */
export const runsInline = () => process.env.IMPULSE_RUN_INLINE === '1' && process.env.IMPULSE_WORKER === '0'
