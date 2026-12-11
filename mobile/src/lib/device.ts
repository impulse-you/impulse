// The device id the sign-in calls carry. A browser is handed a signed cookie by the sign-in page, and the limits
// on sign-in codes count against it (src/safety/device.ts on the server). The app has no cookie jar to trust, so
// the server hands it the same signed value in the answer to /api/config, and the app keeps it in the keystore
// and sends it in a header. It is the phone's, not the person's: it stays through sign-out.
import { api, setDevice } from './api'
import { secret } from './store'

const KEY = 'impulse.device'

export interface AppConfig {
  turnstileSiteKey: string | null
  country: string | null
  siteUrl: string
  numbers: { whatsapp?: string; telegram?: string; imessage?: string; call?: string }
  device?: string
}

/** Reads what the sign-in screen needs, and makes sure this phone has its device id. */
export async function loadConfig(): Promise<AppConfig> {
  const have = await secret.get(KEY)
  if (have) setDevice(have)
  const cfg = await api<AppConfig>('/config')
  if (cfg.device) {
    await secret.set(KEY, cfg.device)
    setDevice(cfg.device)
  }
  return cfg
}
