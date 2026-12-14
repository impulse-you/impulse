// Bringing the model onto the phone: one large file from Hugging Face, fetched once. The download survives the app
// closing (its paused state is kept and taken up again), says how far it has got, and the finished file is checked
// against the checksum pinned in file.json before it is ever loaded, so a broken or swapped file is never run.
import { Directory, DownloadTask, File, Paths, type DownloadPauseState } from 'expo-file-system'
import { kept } from '@/lib/store'
import type { ModelFile } from './pick'

const PAUSED = 'model:download'
const CHOSEN = 'model:chosen'

/** Where model files live: the app's own documents, which the phone keeps until the app is removed or erased. */
export const modelDir = () => new Directory(Paths.document, 'models')
export const modelPath = (m: ModelFile) => new File(modelDir(), m.file)

/** The model this phone settled on, once its file is whole and checked. */
export async function chosenModel(): Promise<string | undefined> {
  return kept.get<string>(CHOSEN)
}

/** True when the file is on the phone and was checked. */
export async function ready(m: ModelFile): Promise<boolean> {
  return (await chosenModel()) === m.id && modelPath(m).exists
}

export interface Progress { done: number; total: number }

/**
 * Downloads `m`, taking up where an earlier download stopped. Resolves once the file is whole and its checksum
 * matches; rejects with words a person can act on otherwise. Aborting keeps what has come so far.
 */
export async function download(m: ModelFile, onProgress: (p: Progress) => void, signal?: AbortSignal): Promise<void> {
  const dir = modelDir()
  if (!dir.exists) dir.create({ intermediates: true })
  const target = modelPath(m)
  const report = (p: { bytesWritten: number }) => onProgress({ done: p.bytesWritten, total: m.bytes })
  const saved = await kept.get<DownloadPauseState & { id?: string }>(PAUSED)
  const task = saved && saved.id === m.id ? DownloadTask.fromSavable(saved, { onProgress: report }) : new DownloadTask(m.url, target, { onProgress: report })
  const pause = () => {
    void task.pauseAsync().then(() => kept.set(PAUSED, { ...task.savable(), id: m.id })).catch(() => undefined)
  }
  signal?.addEventListener('abort', pause)
  let got: File | null
  try {
    got = saved && saved.id === m.id ? await task.resumeAsync() : await task.downloadAsync()
  } catch {
    await kept.remove(PAUSED)
    throw new Error('The download stopped. Check your connection and try again.')
  } finally {
    signal?.removeEventListener('abort', pause)
  }
  // Paused (the person left, or the phone went offline): what has come is kept for next time.
  if (!got) return
  await kept.remove(PAUSED)
  onProgress({ done: m.bytes, total: m.bytes })
  if (got.size !== m.bytes || (await got.digest('SHA-256')).toLowerCase() !== m.sha256) {
    got.delete()
    throw new Error('The model file did not arrive whole. Please download it again.')
  }
  if (got.uri !== target.uri) await got.move(target)
  await kept.set(CHOSEN, m.id)
}

/** Deletes every model file and what was kept of a download (Erase everything). */
export async function forgetModels(): Promise<void> {
  await Promise.all([kept.remove(PAUSED), kept.remove(CHOSEN)])
  const dir = modelDir()
  if (dir.exists) dir.delete()
}
