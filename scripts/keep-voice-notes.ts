// Keeps the sound of voice notes that arrived before it was kept. See src/gateway/keep.ts.
//   node --env-file=.env scripts/keep-voice-notes.ts
// On production the image carries src/ only, so run the same thing there with:
//   node -e "import('./src/gateway/keep.ts').then(m => m.keepOldNotes()).then(r => (console.log(r), process.exit(0)))"
import { keepOldNotes } from '../src/gateway/keep.ts'
import { closeDb } from '../src/db/pool.ts'

console.log(await keepOldNotes())
await closeDb()
