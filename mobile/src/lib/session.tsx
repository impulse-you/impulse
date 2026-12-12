// Who is signed in on this phone. The session is a token in the keystore, given by the sign-in calls and sent as
// a bearer header on every call after. On start the app reads it and asks the server who it is: an answer shows
// the app, "not signed in" clears it. With no connection the last known person is shown, so the app opens on a
// train as it does at home, and the chat says what it could not load.
import { endCall } from '@/call/session'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Me } from '@shared/me'
import { api, ApiError, setToken, whenSignedOut } from './api'
import { forgetPhone } from './notify'
import { kept, PERSON, secret } from './store'

const KEY = 'impulse.session'
const ME = `${PERSON}me`

export interface Session {
  /** 'loading' until the keystore has been read. */
  status: 'loading' | 'out' | 'in'
  me: Me | undefined
  /** Keeps a session the sign-in calls returned, and loads who it is. */
  signIn: (token: string) => Promise<Me>
  signOut: () => Promise<void>
  /** Asks the server again who is signed in (after the profile form, after a setting changes). */
  refresh: () => Promise<Me | undefined>
}

const Ctx = createContext<Session | undefined>(undefined)

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [status, setStatus] = useState<Session['status']>('loading')
  const [me, setMe] = useState<Me>()

  const forget = useCallback(async () => {
    // A call belongs to the person who started it: it ends when they sign out.
    endCall()
    setToken(undefined)
    setMe(undefined)
    setStatus('out')
    qc.clear()
    await Promise.all([secret.remove(KEY), kept.clearPerson()])
  }, [qc])

  const load = useCallback(async (): Promise<Me | undefined> => {
    try {
      const m = await api<Me>('/me')
      setMe(m)
      void kept.set(ME, m)
      return m
    } catch (e) {
      // "Not signed in" is handled where every call is (whenSignedOut). Anything else leaves what is shown.
      if (e instanceof ApiError && e.status === 401) return undefined
      throw e
    }
  }, [])

  useEffect(() => {
    whenSignedOut(() => void forget())
    void (async () => {
      const token = await secret.get(KEY)
      if (!token) return setStatus('out')
      setToken(token)
      const last = await kept.get<Me>(ME)
      if (last) {
        // Known from last time: the app opens at once, and the server is asked behind it.
        setMe(last)
        setStatus('in')
        void load().catch(() => undefined)
        return
      }
      try {
        setStatus((await load()) ? 'in' : 'out')
      } catch {
        // No connection and nothing kept: the sign-in screens are the only honest thing to show.
        setStatus('out')
      }
    })()
  }, [forget, load])

  const value = useMemo<Session>(() => ({
    status,
    me,
    async signIn(token) {
      await secret.set(KEY, token)
      setToken(token)
      const m = await load()
      if (!m) throw new ApiError('Please sign in again.', 401)
      setStatus('in')
      return m
    },
    async signOut() {
      // The server is told first, so the session is ended there even if this phone is then lost. Its
      // notifications end with the session (the phone's row goes with it), and are taken back here too.
      await forgetPhone().catch(() => undefined)
      await api('/auth/signout', {}).catch(() => undefined)
      await forget()
    },
    refresh: load,
  }), [status, me, load, forget])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** Where a signed-in person stands: the profile form first, then the waitlist while Impulse is full, then the app. */
export function standing(me: Me): 'profile' | 'waitlist' | 'open' {
  if (!me.user.name || !me.user.email) return 'profile'
  return me.user.status === 'waitlist' ? 'waitlist' : 'open'
}

export function useSession(): Session {
  const s = useContext(Ctx)
  if (!s) throw new Error('useSession outside SessionProvider')
  return s
}
