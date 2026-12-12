// The same two stores in a browser, where the app is only ever run to look at a screen while developing it. A
// browser has no keystore, so both are the page's own storage here. Never shipped: the app is an Android app.
const read = (key: string) => (typeof localStorage === 'undefined' ? null : localStorage.getItem(key))

export const secret = {
  get: async (key: string) => read(`secret:${key}`),
  set: async (key: string, value: string) => void localStorage.setItem(`secret:${key}`, value),
  remove: async (key: string) => void localStorage.removeItem(`secret:${key}`),
}

export const PERSON = 'person:'

export const kept = {
  async get<T>(key: string): Promise<T | undefined> {
    const v = read(key)
    if (v == null) return undefined
    try {
      return JSON.parse(v) as T
    } catch {
      return undefined
    }
  },
  set: async (key: string, value: unknown) => void localStorage.setItem(key, JSON.stringify(value)),
  remove: async (key: string) => void localStorage.removeItem(key),
  async clearPerson() {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PERSON)) localStorage.removeItem(k)
  },
}
