import { Redirect } from 'expo-router'
// Until this has a screen of its own here, it opens Impulse's own page for it, signed in (app/web.tsx).
export default function Page() {
  return <Redirect href={{ pathname: '/web', params: { to: '/settings/privacy' } }} />
}
