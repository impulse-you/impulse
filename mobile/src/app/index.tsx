// The first screen, which is always there: what it shows depends on who is holding the phone. Nobody signed in
// sees the welcome. Someone new sees the profile form, then the waitlist while Impulse is full. Everyone else
// sees their chat.
import { standing, useSession } from '@/lib/session'
import Home from '@/screens/Home'
import Profile from '@/screens/Profile'
import Waitlist from '@/screens/Waitlist'
import Welcome from '@/screens/Welcome'

export default function First() {
  const { status, me } = useSession()
  if (status !== 'in' || !me) return <Welcome />
  const at = standing(me)
  return at === 'profile' ? <Profile /> : at === 'waitlist' ? <Waitlist /> : <Home />
}
