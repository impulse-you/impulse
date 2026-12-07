// "Add to Home Screen": the option in Settings (first until Impulse has been opened as the app once, last
// after), and what tapping Install does.
// Android installs the app in one tap, through the browser's own dialog, and a toast says it is done. An iPhone
// or iPad has no such dialog, so it is shown a real recording of doing it by hand (install-guide.tsx).
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'
import { api } from '@/lib/api'
import { askToInstall, browser, installedWithin, noDialogNote, onInstallRequest, requestInstall, samsungInternet, shouldOffer, useInstall } from '@/lib/install'
import { InstallGuide } from '@/components/install-guide'

/** The option itself. Settings decides where it sits. */
export function AddToHomeScreen() {
  const s = useInstall()
  if (!shouldOffer(s)) return null
  return (
    <Section title="App">
      <Row icon={<Smartphone />} title="Add to Home Screen" detail="Open Impulse like an app, and get extra features.">
        <Button size="sm" variant="outline" onClick={requestInstall}>Install</Button>
      </Row>
    </Section>
  )
}

/** The demo dialog, mounted once for the whole workspace. */
export function InstallDialogs({ installed }: { installed?: boolean }) {
  const s = useInstall()
  const [how, setHow] = useState(false)
  // Samsung Internet's own menu steps, shown when it gives no dialog or its dialog installed nothing.
  const [samsungSteps, setSamsungSteps] = useState(false)
  const qc = useQueryClient()
  // Installed on a phone: recorded once on the account, the first time Impulse is opened as the app. That is the
  // one sign both phones give; agreeing to Android's install dialog does not count until the app is opened.
  // Settings then moves the option from the top to the bottom, and the admin dashboard counts it. It only moves
  // the option, never hides it, so a record that has gone out of date (the app since removed) does no harm and
  // never needs clearing.
  useEffect(() => {
    if (s.done && installed === false) void api('/me/app-installed', {}).then(() => qc.invalidateQueries({ queryKey: ['me'] })).catch(() => {})
  }, [s.done, installed])
  useEffect(() => onInstallRequest(async () => {
    // An iPhone: the guided demo.
    if (s.platform === 'ios') return setHow(true)
    // Android: the browser's own dialog. Without one, say why, and on Samsung Internet show its menu's steps.
    if (!s.canPrompt) return samsungInternet() ? setSamsungSteps(true) : toast(noDialogNote())
    if (!(await askToInstall())) return
    // Agreeing is not installing yet: the browser may still show its own screens (Samsung shows Play Protect's,
    // which take a person well past any short wait). So it is never said to be installed, nor are steps shown,
    // until the browser itself says it is done, however long that takes.
    toast('Finish installing in the window your browser shows. Impulse will then be in your apps.')
    if (await installedWithin(5 * 60_000)) toast('Impulse is installed. Open it from your apps.')
  }), [s.canPrompt, s.platform])
  return (
    <>
    <Dialog open={samsungSteps} onOpenChange={setSamsungSteps}>
      <DialogContent title="Add Impulse to your Home Screen" description={noDialogNote()}>
        <Button className="w-full" onClick={() => setSamsungSteps(false)}>OK</Button>
      </DialogContent>
    </Dialog>
    <Dialog open={how} onOpenChange={setHow}>
      <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? 'This page is open inside another app. Open it in Safari first. Tap the menu here and choose "Open in Safari" or "Open in browser".' : undefined}>
        <InstallGuide browser={browser()} />
      </DialogContent>
    </Dialog>
    </>
  )
}
