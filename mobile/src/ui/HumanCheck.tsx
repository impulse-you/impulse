// The human check on the sign-in screen. It must run on a page of Impulse's own site (the one it is registered
// for), so the server has a bare page that shows only the check (GET /app/check) and the app holds that page in a
// small web view. Most of the time it draws nothing and answers by itself; when it needs a tap, its box shows.
// An answer is good for one request for a code: after each, `reset` asks for a fresh one.
import { useCallback, useRef, useState } from 'react'
import { View } from 'react-native'
import { FRAMES, Web, type WebHandle } from './Web'
import { answerFor } from '../lib/check-rules'
import { API } from '../lib/config'

export interface HumanCheck {
  /** The answer to send with a request for a code, once the check has passed. */
  token: string | undefined
  /** Asks for a fresh answer: the last one is spent. */
  reset: () => void
  /** The check itself, to place on the screen. */
  view: React.ReactNode
}

/**
 * `needed` is false where no check is set up (a developer's machine): then nothing is drawn or waited for. It is
 * undefined until the server has said which: then nothing is drawn, and there is no answer yet.
 */
export function useHumanCheck(needed: boolean | undefined): HumanCheck {
  const [token, setToken] = useState<string>()
  const web = useRef<WebHandle>(null)
  const reset = useCallback(() => {
    setToken(undefined)
    web.current?.reload()
  }, [])
  const view = needed ? (
    <View style={{ height: 72, alignItems: 'center' }}>
      <Web
        ref={web}
        source={{ uri: `${API}/app/check` }}
        originWhitelist={FRAMES}
        style={{ width: 320, height: 72, backgroundColor: 'transparent' }}
        scrollEnabled={false}
        overScrollMode="never"
        onMessage={(e) => {
          try {
            const m = JSON.parse(e.nativeEvent.data) as { token?: string; expired?: boolean; error?: string }
            if (typeof m.token === 'string') setToken(m.token)
            else if (m.expired || m.error !== undefined) reset()
          } catch {
            /* not from our page */
          }
        }}
      />
    </View>
  ) : null
  return { token: answerFor(needed, token), reset, view }
}
