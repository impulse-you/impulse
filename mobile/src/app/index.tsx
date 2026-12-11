// The first screen, which is always there: what it shows depends on who is holding the phone. Nobody signed in
// sees the welcome. Someone new sees the profile form, then the waitlist while Impulse is full. Everyone else
// sees their chat, after one offer to connect Google for someone who has just signed up. A build the server no
// longer serves sees only how to update.
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { BUILD } from '@/lib/config'
import { standing, useSession } from '@/lib/session'
import { tooOld } from '@/lib/version'
import { loadFirstRun, useFirstRun } from '@/lib/first-run'
import ConnectGoogle from '@/screens/ConnectGoogle'
import Home from '@/screens/Home'
import Profile from '@/screens/Profile'
import Waitlist from '@/screens/Waitlist'
import Update from '@/screens/Update'
import Welcome from '@/screens/Welcome'

export default function First() {
  const { status, me } = useSession()
  const firstRun = useFirstRun()
  useEffect(() => loadFirstRun(), [])
  const served = useQuery({ queryKey: ['version'], queryFn: () => api<{ app?: { android?: { min?: number } } }>('/version'), staleTime: 3600_000 })
  if (tooOld(BUILD, served.data?.app?.android?.min)) return <Update />
  if (status !== 'in' || !me) return <Welcome />
  const at = standing(me)
  if (at === 'profile') return <Profile />
  if (at === 'waitlist') return <Waitlist />
  // Just signed up: Google is offered once before the chat. Nothing is drawn until the phone has said whether it is due.
  if (firstRun === undefined) return null
  return firstRun ? <ConnectGoogle /> : <Home />
}
