// The first screen, which is always there: the setup until Impulse can think on this phone, then the person's chat.
import { useSession } from '@/lib/session'
import { useSetup } from '@/local/setup'
import Home from '@/screens/Home'
import Setup from '@/screens/Setup'

export default function First() {
  const { status } = useSession()
  const setup = useSetup()
  if (status !== 'in' || setup.at !== 'ready') return <Setup />
  return <Home />
}
