// Connecting the contacts on this phone (issue #348). Only names and numbers are read. They go to Impulse in
// batches and are kept there for three things: showing who among them is on Impulse, listing the rest to invite,
// and letting the person's own Impulse look a name up. A sync replaces what Impulse holds, so someone taken off
// the phone is gone from Impulse at the next one. Disconnecting deletes them all (app/privacy.tsx).
//
// The phone's own question is asked only from the screen that explains all this first (app/people.tsx), never
// from here by itself.
import { ContactField, Contact, getPermissionsAsync, requestPermissionsAsync } from 'expo-contacts'
import { api } from './api'
import { batches, BATCH, dueForSync, prepare, type FromPhone } from './phonebook-rules'
import { kept, PERSON } from './store'

/** When this phone last sent its contacts. */
const SYNCED = `${PERSON}contacts-synced`
/** The most contacts read from the phone: the server keeps no more for one account. */
const MOST = 5000

export type ContactsAccess = 'granted' | 'ask' | 'blocked'

export async function contactsAccess(): Promise<ContactsAccess> {
  const p = await getPermissionsAsync()
  return p.granted ? 'granted' : p.canAskAgain ? 'ask' : 'blocked'
}

/** Shows the phone's own question. Called only by the tap on "Connect contacts". */
export async function askForContacts(): Promise<ContactsAccess> {
  const p = await requestPermissionsAsync()
  return p.granted ? 'granted' : p.canAskAgain ? 'ask' : 'blocked'
}

async function readPhone(): Promise<FromPhone[]> {
  const all: FromPhone[] = []
  for (let offset = 0; offset < MOST; offset += BATCH) {
    const page = (await Contact.getAllDetails([ContactField.FULL_NAME, ContactField.PHONES], { limit: BATCH, offset })) as FromPhone[]
    all.push(...page)
    if (page.length < BATCH) break
  }
  return all
}

/** Reads the phone's contacts and sends them all. Answers how many Impulse now keeps. */
export async function syncContacts(country: string): Promise<number> {
  const ready = prepare(await readPhone(), country)
  const parts = batches(ready)
  let started: string | undefined
  let total = 0
  for (const [i, contacts] of parts.entries()) {
    const r = await api<{ started: string; total: number }>('/contacts/sync', { contacts, ...(started ? { started } : {}), ...(i === parts.length - 1 ? { done: true } : {}) })
    started = r.started
    total = r.total
  }
  await kept.set(SYNCED, Date.now())
  return total
}

/**
 * Sends the list again when a week has passed, for someone who connected their contacts and still allows them.
 * Quietly: it asks nothing, and a failure waits for the next time the app opens.
 */
export async function syncIfDue(country: string): Promise<void> {
  const last = await kept.get<number>(SYNCED)
  // Never connected from this phone: nothing is read without the person's own tap.
  if (!last || !dueForSync(last)) return
  if ((await contactsAccess()) !== 'granted') return
  await syncContacts(country)
}

/** Disconnect: Impulse deletes every contact it holds, and this phone stops sending them. */
export async function disconnectContacts(): Promise<void> {
  await api('/contacts/disconnect', {})
  await kept.remove(SYNCED)
}
