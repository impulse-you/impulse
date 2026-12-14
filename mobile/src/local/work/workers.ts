// Which worker does which kind of task. Loaded once at start, so every kind is known before any task runs.
import { browse } from '../browser/loop'
import { researchWorker } from '../browser/search'
import { mailWorker } from './mail'
import { addWorker } from './runner'

addWorker('browse', browse)
addWorker('research', researchWorker('research'))
addWorker('plan', researchWorker('plan'))
addWorker('mail', mailWorker)
addWorker('other', researchWorker('research'))
import '../connect/phone'
import '../connect/google'
import '../connect/github'
import '../connect/skill'
import '../people/people'
import '../export'
import '../import'
import '../files/read'
import '../files/calculate'
