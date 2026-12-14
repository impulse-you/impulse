// A link tapped somewhere on the phone and handed to the app. A code from someone's Impulse (impulse://c/… to connect,
// impulse://m/… a message) is kept and given to the chat as the person had pasted it (screens/Home.tsx). Google's
// sign-in return belongs to the sign-in that asked for it, which hears it itself. Any other link of Impulse's is
// turned into the screen it means (lib/links.ts).
import { appPath, INCOMING } from '@/lib/links'
import { kept } from '@/lib/store'

export async function redirectSystemPath({ path }: { path: string; initial: boolean }): Promise<string> {
  try {
    const code = path.match(/^\/?(?:impulse:\/\/)?([cm])\/([A-Za-z0-9\-_.]+)/)
    if (code) {
      await kept.set(INCOMING, `impulse://${code[1]}/${code[2]}`)
      return '/'
    }
    if (/oauth2redirect/.test(path)) return '/'
    return appPath(path).to
  } catch {
    return '/'
  }
}
