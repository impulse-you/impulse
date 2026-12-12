// What the app keeps on the phone, in two places. The session and the device id are secrets: they go in the
// phone's keystore. Everything else (the theme choice, drafts, the last messages of a chat) is ordinary and goes
// in a small key and value table. Both are emptied at sign-out, so nothing of one person's shows to the next.
import * as SecureStore from 'expo-secure-store'
import Storage from 'expo-sqlite/kv-store'

export const secret = {
  get: (key: string) => SecureStore.getItemAsync(key),
  set: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  remove: (key: string) => SecureStore.deleteItemAsync(key),
}

export const kept = {
  async get<T>(key: string): Promise<T | undefined> {
    const v = await Storage.getItem(key)
    if (v == null) return undefined
    try {
      return JSON.parse(v) as T
    } catch {
      return undefined
    }
  },
  set: (key: string, value: unknown) => Storage.setItem(key, JSON.stringify(value)),
  remove: (key: string) => Storage.removeItem(key),
  /** Everything kept for the signed-in person. The theme and the device id are the phone's, and stay. */
  async clearPerson() {
    const keys = await Storage.getAllKeys()
    await Promise.all(keys.filter((k) => k.startsWith(PERSON)).map((k) => Storage.removeItem(k)))
  },
}

/** Keys that hold something of the signed-in person's start with this. */
export const PERSON = 'person:'
