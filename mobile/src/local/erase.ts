// Erase everything: what Impulse keeps on this phone goes, all of it, in one step. Scheduled notifications are taken
// back, the database file is deleted, and what the key and value store keeps of the person is emptied. Parts of the
// app that keep more (connected accounts' tokens, the browser's logins, the model file, trusted people's keys) add
// what they forget with onErase, so nothing of the person's is left behind.
import { cancelAllNotify } from '@/lib/notify'
import { kept } from '@/lib/store'
import { closeLocal } from './start'

const more: Array<() => Promise<void>> = []
export function onErase(f: () => Promise<void>) {
  more.push(f)
}

export async function erase(): Promise<void> {
  await cancelAllNotify()
  for (const f of more) await f().catch(() => undefined)
  closeLocal()
  const { deletePhoneDb } = await import('./db/expo')
  await deletePhoneDb()
  await kept.clearPerson()
}
