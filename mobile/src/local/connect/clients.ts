// The sign-in clients the app uses for connected accounts. These are public identifiers, not secrets: an app on a
// phone cannot keep a secret, so Google's phone clients and GitHub's device flow need none, and each provider checks
// the app itself (its bundle ID or package and signing key) instead. Impulse's own build carries Impulse's; a build
// from the open source may set its own through these EXPO_PUBLIC_ settings, and a provider with no client is simply
// not offered.
export const CLIENTS = {
  /** Google's iOS client in the Impulse project (you.impulse.app). */
  googleIos: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '748435336083-42rhl4c76cbv1v4t46h11jqmj3c7nja3.apps.googleusercontent.com',
  /** Google's Android client. Impulse's own is for builds signed with the debug key until the Play signing key's is added. */
  googleAndroid: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID ?? '748435336083-inuqojpu786f5sb1gp016cd6m25t950j.apps.googleusercontent.com',
  /** The Impulse GitHub App's client ID, with its device flow turned on. */
  github: process.env.EXPO_PUBLIC_GITHUB_CLIENT_ID ?? 'Iv23li7HZHOHtEMjOWd8',
} as const

/** Google's redirect for a phone client: the client ID reversed, as the app's own scheme. */
export const googleScheme = (clientId: string) => `com.googleusercontent.apps.${clientId.replace(/\.apps\.googleusercontent\.com$/, '')}`
