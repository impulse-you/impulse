// An Impulse link tapped somewhere on the phone and handed to the app by Android. The link is one of the web's
// addresses, and the app's screens have their own, so it is turned into the screen it means (lib/links.ts). An
// invite link has no screen: its code is kept, and sent when the person signs up.
import { appPath } from '@/lib/links'
import { kept } from '@/lib/store'

export async function redirectSystemPath({ path }: { path: string; initial: boolean }): Promise<string> {
  try {
    const r = appPath(path)
    if (r.invite) await kept.set('invite', r.invite)
    return r.to
  } catch {
    return '/'
  }
}
