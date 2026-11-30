// "Add to Home Screen": the option at the top of Settings, and the dialogs behind it.
// Android installs the app in one tap, through the browser's own dialog, and is then offered "Open". An iPhone
// or iPad has no such dialog, so it is shown a guided demo of doing it by hand (install-guide.tsx).
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/misc'
import { api } from '@/lib/api'
import { askToInstall, browser, onInstallRequest, openAppLink, requestInstall, shouldOffer, shouldOfferOpen, useInstall } from '@/lib/install'
import { InstallGuide, stepsFor } from '@/components/install-guide'

/** The option itself, first thing in Settings. */
export function AddToHomeScreen({ recently }: { recently?: boolean }) {
  const s = useInstall()
  // Already installed on this phone, and this is the browser: the same place offers to open the app instead.
  if (shouldOfferOpen(s)) {
    return (
      <Section title="App">
        <Row icon={<Smartphone />} title="Impulse is installed" detail="Open it as an app, without the browser bar.">
          <Button size="sm" variant="outline" asChild><a href={openAppLink()}>Open</a></Button>
        </Row>
      </Section>
    )
  }
  if (!shouldOffer(s, recently)) return null
  return (
    <Section title="App">
      <Row icon={<Smartphone />} title="Add to Home Screen" detail="Open Impulse like an app, from its own icon.">
        <Button size="sm" variant="outline" onClick={requestInstall}>Add</Button>
      </Row>
    </Section>
  )
}

/** The dialogs, mounted once for the whole workspace. */
export function InstallDialogs() {
  const s = useInstall()
  const qc = useQueryClient()
  // Opened from the home screen: the account is told, each time, which is all an iPhone's browser has to go by
  // later (see shouldOffer). The server keeps it for a few days after the last time.
  useEffect(() => {
    if (!s.done) return
    void api('/me/home-screen', {}).then(() => qc.invalidateQueries({ queryKey: ['me'] })).catch(() => {})
  }, [s.done, qc])
  const [how, setHow] = useState(false)
  const [after, setAfter] = useState(false)
  useEffect(() => onInstallRequest(async () => {
    // An iPhone: the guided demo. Anything else has the browser's own install dialog, or was not offered this.
    if (!s.canPrompt) return void (s.platform === 'ios' && setHow(true))
    if ((await askToInstall()) && s.platform === 'android') setAfter(true)
  }), [s.canPrompt, s.platform])
  return (
    <>
      <Dialog open={how} onOpenChange={setHow}>
        <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? 'This page is open inside another app. Open it in Safari first: tap the menu here and choose "Open in Safari" or "Open in browser".' : undefined}>
          <InstallGuide steps={stepsFor(browser())} />
        </DialogContent>
      </Dialog>
      <Dialog open={after} onOpenChange={setAfter}>
        <DialogContent
          title={s.ready ? 'Impulse is installed' : 'Installing Impulse'}
          description={s.ready ? 'It is on this phone now, with your other apps.' : 'Your phone is putting it in place.'}
        >
          {s.ready ? (
            <Button asChild className="w-full"><a href={openAppLink()}>Open Impulse</a></Button>
          ) : (
            <Button className="w-full" disabled aria-busy><Spinner /> Finishing the install…</Button>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
