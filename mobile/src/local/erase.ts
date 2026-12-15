// Erase everything: what Impulse keeps on this phone goes, all of it, in one step. Scheduled notifications are taken
// back, the browser forgets every login, the files sent and the model are deleted, the database file is deleted, and
// what the key and value store keeps of the person is emptied. Parts of the
// app that keep more (connected accounts' tokens, the browser's logins, the model file, trusted people's keys) add
// what they forget with onErase, so nothing of the person's is left behind.
import { Directory, Paths } from 'expo-file-system'
import { cancelAllNotify } from '@/lib/notify'
import { kept } from '@/lib/store'
import { sentDir } from '@/lib/upload'
import { deletePhoneDb } from './db/expo'
import { erasers } from './erasers'
import { releaseModel } from './model'
import { forgetModels } from './model/download'
import { closeLocal } from './start'
import { forgetBrowser, stopBackground } from './work/background'
import { pauseWork } from './work/runner'
import { setView } from './browser/driver'

export { onErase } from './erasers'

export async function erase(): Promise<void> {
  // The work in hand stops first: a task or an answer still going would otherwise write into what is being erased.
  pauseWork()
  await stopBackground().catch(() => undefined)
  setView({ mode: 'off' })
  await cancelAllNotify()
  for (const f of erasers()) await f().catch(() => undefined)
  await forgetBrowser().catch(() => undefined)
  await closeLocal()
  // The files the person sent, the copies saved for sharing, and the model itself.
  for (const dir of [sentDir(), new Directory(Paths.cache, 'copies')]) {
    try {
      if (dir.exists) dir.delete()
    } catch {
      // Already gone.
    }
  }
  await releaseModel()
  await forgetModels().catch(() => undefined)
  await deletePhoneDb()
  await kept.clearPerson()
}
