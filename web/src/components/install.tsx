// "Add to Home Screen" in Settings. On Android one tap opens the browser's own install dialog; on an iPhone or
// iPad, and on Android browsers without that dialog, it plays a guided demo of doing it by hand (install-guide.tsx). Not shown once
// Impulse is running from the home screen, nor on a computer that has nothing to offer.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { askToInstall, browser, useInstall } from '@/lib/install'
import { AFTER_INSTALL, InstallGuide, stepsFor } from '@/components/install-guide'

export function AddToHomeScreen({ added }: { added?: boolean }) {
  const s = useInstall()
  const qc = useQueryClient()
  const [how, setHow] = useState(false)
  const [after, setAfter] = useState(false)
  // Once it is on their home screen (running from there now, or the install dialog was just accepted), that is
  // remembered for the person, so the offer is gone in the browser too and on their next visit.
  useEffect(() => {
    if (!s.done || added) return
    void api('/me/home-screen', {}).then(() => qc.invalidateQueries({ queryKey: ['me'] })).catch(() => {})
  }, [s.done, added, qc])
  // Android has just installed it. Where the icon lands is the phone's choice, and on many it is only the list
  // of all apps: the person is shown how to bring it to the home screen. (Shown before the option goes away.)
  if (after) {
    return (
      <Dialog open onOpenChange={(open) => !open && setAfter(false)}>
        <DialogContent title="Impulse is installed" description="If its icon is not on your Home screen yet, here is how to put it there.">
          <InstallGuide steps={AFTER_INSTALL} />
        </DialogContent>
      </Dialog>
    )
  }
  if (s.done || added) return null
  // A computer gets the option only when its browser can install the app; a phone always does.
  if (s.platform === 'other' && !s.canPrompt) return null
  const ios = s.platform === 'ios'
  return (
    <Section title="App">
      <Row icon={<Smartphone />} title="Add to Home Screen" detail="Open Impulse like an app, from its own icon.">
        <Button size="sm" variant="outline" onClick={async () => {
          if (!s.canPrompt) return setHow(true)
          const android = s.platform === 'android'
          if ((await askToInstall()) && android) setAfter(true)
        }}>Add</Button>
      </Row>
      <Dialog open={how} onOpenChange={setHow}>
        <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? `This page is open inside another app. Open it in ${ios ? 'Safari' : 'Chrome'} first: tap the menu here and choose "Open in ${ios ? 'Safari' : 'Chrome'}" or "Open in browser".` : undefined}>
          <InstallGuide steps={stepsFor(browser())} />
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">The first time you open it from the Home Screen, you may need to sign in once more.</p>
        </DialogContent>
      </Dialog>
    </Section>
  )
}
