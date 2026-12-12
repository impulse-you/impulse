// The human check on the sign-in screen. It must run on a page of Impulse's own site (the one it is registered
// for), so the server has a bare page that shows only the check (GET /app/check) and the app holds that page in a
// small web view. Most of the time it draws nothing and answers by itself; when it needs a tap, its box shows.
// An answer is good for one request for a code: after each, `reset` asks for a fresh one.
import { useCallback, useEffect, useRef, useState } from 'react'
import { View } from 'react-native'
import { FRAMES, Web, type WebHandle } from './Web'
import { answerFor, CHECK_SILENCE_MS, retryAfter } from '../lib/check-rules'
import { API } from '../lib/config'

export interface HumanCheck {
  /** The answer to send with a request for a code, once the check has passed. */
  token: string | undefined
  /** Asks for a fresh answer: the last one is spent. */
  reset: () => void
  /** The check failed or stayed silent through every try: the screen says so, and `retry` starts over. */
  stuck: boolean
  retry: () => void
  /** The check itself, to place on the screen. */
  view: React.ReactNode
}

/**
 * `needed` is false where no check is set up (a developer's machine): then nothing is drawn or waited for. It is
 * undefined until the server has said which: then nothing is drawn, and there is no answer yet.
 *
 * A check that reports a failure, or says nothing for a while (its script never arrived), is asked again by itself
 * a few times with a longer wait each time, and then the app stops and says so (lib/check-rules.ts).
 */
export function useHumanCheck(needed: boolean | undefined): HumanCheck {
  const [token, setToken] = useState<string>()
  const [failures, setFailures] = useState(0)
  /** The check is showing its box and waiting for the person's tap: that is not silence. */
  const [asking, setAsking] = useState(false)
  const web = useRef<WebHandle>(null)
  const reset = useCallback(() => {
    setToken(undefined)
    setAsking(false)
    web.current?.reload()
  }, [])
  const wait = retryAfter(failures)
  const stuck = wait === undefined
  const waiting = needed === true && token === undefined && !stuck && !asking
  // Silence counts as a failure once it has lasted long enough.
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setFailures((n) => n + 1), CHECK_SILENCE_MS)
    return () => clearTimeout(t)
  }, [waiting, failures])
  // After a failure the check is asked again, once its wait is over.
  useEffect(() => {
    if (!failures || wait === undefined || token !== undefined) return
    const t = setTimeout(() => (setAsking(false), web.current?.reload()), wait)
    return () => clearTimeout(t)
  }, [failures, wait, token])
  const retry = useCallback(() => {
    setFailures(0)
    reset()
  }, [reset])
  const view = needed ? (
    <View style={{ height: 72, alignItems: 'center' }}>
      <Web
        ref={web}
        source={{ uri: `${API}/app/check` }}
        originWhitelist={FRAMES}
        style={{ width: 320, height: 72, backgroundColor: 'transparent' }}
        scrollEnabled={false}
        overScrollMode="never"
        onError={() => setFailures((n) => n + 1)}
        onMessage={(e) => {
          try {
            const m = JSON.parse(e.nativeEvent.data) as { token?: string; expired?: boolean; asking?: boolean; error?: string }
            if (typeof m.token === 'string') {
              setAsking(false)
              setFailures(0)
              setToken(m.token)
            } else if (m.expired) reset()
            else if (m.asking) setAsking(true)
            else if (m.error !== undefined) {
              setToken(undefined)
              setAsking(false)
              setFailures((n) => n + 1)
            }
          } catch {
            /* not from our page */
          }
        }}
      />
    </View>
  ) : null
  return { token: answerFor(needed, token), reset, stuck: needed === true && stuck, retry, view }
}
