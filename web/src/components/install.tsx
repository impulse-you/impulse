// "Add to Home Screen": the option in Settings (first until Impulse is installed once, last after), and what
// tapping Install does.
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
import { askToInstall, browser, noDialogNote, onInstallRequest, requestInstall, shouldOffer, useInstall } from '@/lib/install'
import { InstallGuide, demoNote, stepsFor } from '@/components/install-guide'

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
  const qc = useQueryClient()
  // Installed on a phone: recorded once on the account. Settings then moves the option from the top to the
  // bottom, and the admin dashboard counts it. It only moves the option, never hides it, so a record that has
  // gone out of date (the app since removed) does no harm and never needs clearing.
  const record = () => void api('/me/app-installed', {}).then(() => qc.invalidateQueries({ queryKey: ['me'] })).catch(() => {})
  useEffect(() => {
    if (s.done && installed === false) record()
  }, [s.done, installed])
  useEffect(() => onInstallRequest(async () => {
    // An iPhone: the guided demo.
    if (s.platform === 'ios') return setHow(true)
    // Android: the browser's own dialog, then a toast. Without one, say why.
    if (!s.canPrompt) return toast(noDialogNote())
    if (await askToInstall()) {
      toast('Impulse is installed. Open it from your apps.')
      if (!installed) record()
    }
  }), [s.canPrompt, s.platform, installed])
  return (
    <Dialog open={how} onOpenChange={setHow}>
      <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? 'This page is open inside another app. Open it in Safari first: tap the menu here and choose "Open in Safari" or "Open in browser".' : undefined}>
        <InstallGuide steps={stepsFor(browser())} note={demoNote(browser())} />
      </DialogContent>
    </Dialog>
  )
}
