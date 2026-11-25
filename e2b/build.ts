// Builds both templates. Needs E2B_API_KEY. Usage: npm run e2b:templates [browser|computer]
import { Template, defaultBuildLogger } from 'e2b'
import { BROWSER_TEMPLATE, COMPUTER_TEMPLATE, SIZE, browserTemplate, computerTemplate } from './templates.ts'

if (!process.env.E2B_API_KEY) {
  console.error('E2B_API_KEY is not set. Put it in .env (see .env.example).')
  process.exit(1)
}
const only = process.argv[2]
const jobs = [
  { key: 'browser', name: BROWSER_TEMPLATE, make: browserTemplate },
  { key: 'computer', name: COMPUTER_TEMPLATE, make: computerTemplate },
].filter((j) => !only || j.key === only)

for (const job of jobs) {
  const t0 = Date.now()
  console.log(`building ${job.name} ...`)
  const info = await Template.build(job.make(), job.name, { ...SIZE, onBuildLogs: defaultBuildLogger() })
  console.log(`built ${job.name} in ${Math.round((Date.now() - t0) / 1000)}s`, info)
}
