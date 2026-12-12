// What the app knows about itself and where it finds Impulse (lib/env.ts).
import * as Application from 'expo-application'

export { API, SITE } from './env'
/** This build's number, as Google Play counts builds. The server says the oldest it still serves. */
export const BUILD = Number(Application.nativeBuildVersion ?? 0) || 0
