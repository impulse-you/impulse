// Impulse's own addresses besides the app's, as the server names them (/api/config). The files address is where
// the links to files Impulse made are: knowing it lets the app open such a link inside itself, not hand it to the
// phone's browser. It is kept on the phone, so it is known the moment the app opens, before the server answers.
import { kept } from './store'

const KEY = 'filesUrl'
let files: string | undefined

/** The files address, or nothing when the server has none set up (files are then on the app's own address). */
export const filesUrl = () => files

export function setFilesUrl(url: string | null | undefined) {
  files = url || undefined
  void (files ? kept.set(KEY, files) : kept.remove(KEY))
}

/** What was kept from the last time the server said. */
export async function recallPlaces() {
  if (files === undefined) files = (await kept.get<string>(KEY)) || undefined
}
