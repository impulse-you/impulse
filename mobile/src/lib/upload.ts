// Keeping a file the person sends. With no server to put it up to, it is copied into the app's own documents, where
// it stays until the message is erased; the copy's address is what the message names. The copy is made so a photo
// or a file picked from elsewhere on the phone is still there when Impulse reads it in a task.
import { Directory, File, Paths } from 'expo-file-system'
import { ApiError } from './api'

/** A file's size on the phone, or nothing when it cannot be read. */
export function sizeOf(uri: string): number | undefined {
  try {
    const n = new File(uri).size
    return n > 0 ? n : undefined
  } catch {
    return undefined
  }
}

/** Where the files the person sent are kept. */
export const sentDir = () => new Directory(Paths.document, 'sent')

export async function upload(uri: string, _mime: string, name: string, onProgress?: (done: number) => void): Promise<{ key: string; url: string }> {
  try {
    const dir = sentDir()
    if (!dir.exists) dir.create({ intermediates: true })
    const safe = name.replace(/[^\w.-]+/g, '_').slice(-80) || 'file'
    const to = new File(dir, `${Date.now()}-${safe}`)
    new File(uri).copy(to)
    onProgress?.(1)
    return { key: to.uri, url: to.uri }
  } catch {
    throw new ApiError('That file could not be kept on this phone. Please try again.', 500)
  }
}
