// Where the app finds Impulse. One setting: production unless a developer points it at a server on their own
// machine (EXPO_PUBLIC_API_URL=http://192.168.1.20:3100 npx expo start). Kept apart from anything that needs the
// phone, so the app's rules can be tested without one.
export const API = (process.env.EXPO_PUBLIC_API_URL ?? 'https://app.impulse.you').replace(/\/$/, '')
/** Impulse's site, for the terms and the privacy policy. */
export const SITE = 'https://impulse.you'
