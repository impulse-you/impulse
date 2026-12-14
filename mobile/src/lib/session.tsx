// Who this phone belongs to. There is no account: the person is the one holding the phone, and what Impulse knows of
// them is kept on it (local/). The app opens once the phone's database is ready; "signing out" is erasing everything.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { Me } from '@shared/me'
import { api } from './api'
import { erase } from '@/local/erase'
import { check } from '@/local/setup'

export interface Session {
  /** 'loading' until what the phone keeps has been opened. */
  status: 'loading' | 'in'
  me: Me | undefined
  /** Erases everything Impulse keeps on this phone and starts again. */
  signOut: () => Promise<void>
  /** Reads the person again (after a setting changes). */
  refresh: () => Promise<Me | undefined>
}

const Ctx = createContext<Session | undefined>(undefined)

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient()
  const [me, setMe] = useState<Me>()

  const load = useCallback(async (): Promise<Me | undefined> => {
    const m = await api<Me>('/me')
    setMe(m)
    return m
  }, [])

  useEffect(() => {
    void load().catch(() => undefined)
  }, [load])

  const value = useMemo<Session>(() => ({
    status: me ? 'in' : 'loading',
    me,
    async signOut() {
      await erase()
      qc.clear()
      setMe(undefined)
      // The model went with everything else: the app opens on the setup screen again.
      await check()
      await load().catch(() => undefined)
    },
    refresh: load,
  }), [me, load, qc])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession(): Session {
  const s = useContext(Ctx)
  if (!s) throw new Error('useSession outside SessionProvider')
  return s
}
