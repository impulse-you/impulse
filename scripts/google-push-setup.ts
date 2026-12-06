// Makes the Google Cloud pieces Gmail push needs: the Pub/Sub topic, Gmail's right to publish to it, and the push
// subscription to this app's webhook (connect/pushsetup.ts). Safe to run again: what exists is kept, and the
// subscription's address and audience are brought up to date. With --dry-run it only prints what it would do.
// When Impulse's service account may not do one of these, it prints the gcloud commands for the owner instead.
// Usage: node --env-file=.env scripts/google-push-setup.ts [--dry-run]
// Needs GOOGLE_PUSH_TOPIC, GOOGLE_PUSH_AUDIENCE, GOOGLE_PUSH_SERVICE_ACCOUNT, PUBLIC_URL and GCP_SERVICE_ACCOUNT_KEY.
import { gcloudCommands, setupFromEnv, setupPush, SetupRefused } from '../src/connect/pushsetup.ts'

const dryRun = process.argv.includes('--dry-run')
const s = setupFromEnv()
if (Array.isArray(s)) {
  console.error(`Not set: ${s.join(', ')}. docs/setup.md (Gmail push) says what each is.`)
  process.exit(2)
}
try {
  for (const line of await setupPush(s, { dryRun })) console.log(line)
  if (!dryRun) console.log('Gmail push is ready on Google\'s side. Set the same settings on the app, and watches start for really active people.')
} catch (e) {
  if (!(e instanceof SetupRefused)) throw e
  console.error(`The service account may not do this: ${e.message}`)
  console.error('Run these as the project owner instead (each is safe to run again; "already exists" is fine):')
  for (const c of gcloudCommands(s)) console.error(`  ${c}`)
  console.error(`The account running the last one also needs iam.serviceAccounts.actAs on ${s.serviceAccount} (the Service Account User role).`)
  process.exitCode = 1
}
