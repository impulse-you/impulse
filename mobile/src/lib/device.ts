// The device id the sign-in calls carry. A browser is handed a signed cookie by the sign-in page, and the limits
// on sign-in codes count against it (src/safety/device.ts on the server). The app has no cookie jar to trust, so
// the server hands it the same signed value in the answer to /api/config, and the app keeps it in the keystore
// and sends it in a header. It is the phone's, not the person's: it stays through sign-out.
import { api, setDevice } from './api'
import { recallPlaces, setFilesUrl } from './places'
import { secret } from './store'

const KEY = 'impulse.device'

export interface AppConfig {
  turnstileSiteKey: string | null
  country: string | null
  siteUrl: string
  /** Where the links to files Impulse made are, when that is not the app's own address. */
  filesUrl?: string | null
  numbers: { whatsapp?: string; telegram?: string; imessage?: string; call?: string }
  device?: string
}

/**
 * Reads what the server says of itself: what the sign-in screen needs, and Impulse's other addresses. It also makes
 * sure this phone has its device id. Asked for as the app opens, so it is there by the time it is needed.
 */
export async function loadConfig(): Promise<AppConfig> {
  const have = await secret.get(KEY)
  if (have) setDevice(have)
  await recallPlaces()
  const cfg = await api<AppConfig>('/config')
  setFilesUrl(cfg.filesUrl)
  if (cfg.device) {
    await secret.set(KEY, cfg.device)
    setDevice(cfg.device)
  }
  return cfg
}
