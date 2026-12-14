// What else to forget when everything is erased: each part of the app that keeps something of the person's outside the
// database (account tokens, the browser's logins, the model file, trusted people's keys) adds its own here. Kept apart
// from erase.ts so those parts never import the app's start.
const more: Array<() => Promise<void>> = []

export function onErase(f: () => Promise<void>) {
  more.push(f)
}

export const erasers = (): ReadonlyArray<() => Promise<void>> => more
