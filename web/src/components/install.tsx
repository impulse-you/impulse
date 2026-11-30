// "Add to Home Screen": the option at the top of Settings and in the account menu, and the dialogs behind it.
// On Android one tap opens the browser's own install dialog; on an iPhone or iPad, and on Android browsers
// without that dialog, it plays a guided demo of doing it by hand (install-guide.tsx).
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Smartphone } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { askToInstall, browser, onInstallRequest, requestInstall, shouldOffer, useInstall } from '@/lib/install'
import { AFTER_INSTALL, InstallGuide, stepsFor } from '@/components/install-guide'

/** The option itself, first thing in Settings. */
export function AddToHomeScreen({ added }: { added?: boolean }) {
  const s = useInstall()
  if (!shouldOffer(s, added)) return null
  return (
    <Section title="App">
      <Row icon={<Smartphone />} title="Add to Home Screen" detail="Open Impulse like an app, from its own icon.">
        <Button size="sm" variant="outline" onClick={requestInstall}>Add</Button>
      </Row>
    </Section>
  )
}

/**
 * The dialogs, mounted once for the whole workspace so the option in Settings and the one in the account menu
 * both lead here. It also remembers, for the person, that Impulse is on their home screen.
 */
export function InstallDialogs({ added }: { added?: boolean }) {
  const s = useInstall()
  const qc = useQueryClient()
  const [how, setHow] = useState(false)
  const [after, setAfter] = useState(false)
  // Running from the home screen now, or the install dialog was just accepted: remembered on the account, which
  // is all an iPhone's browser has to go by later.
  useEffect(() => {
    if (!s.done || added) return
    void api('/me/home-screen', {}).then(() => qc.invalidateQueries({ queryKey: ['me'] })).catch(() => {})
  }, [s.done, added, qc])
  useEffect(() => onInstallRequest(async () => {
    if (!s.canPrompt) return setHow(true)
    // Android has installed it. Where the icon lands is the phone's choice, and on many it is only the list of
    // all apps: the person is shown how to bring it to the home screen.
    if ((await askToInstall()) && s.platform === 'android') setAfter(true)
  }), [s.canPrompt, s.platform])
  const ios = s.platform === 'ios'
  return (
    <>
      <Dialog open={how} onOpenChange={setHow}>
        <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? `This page is open inside another app. Open it in ${ios ? 'Safari' : 'Chrome'} first: tap the menu here and choose "Open in ${ios ? 'Safari' : 'Chrome'}" or "Open in browser".` : undefined}>
          <InstallGuide steps={stepsFor(browser())} />
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">The first time you open it from the Home Screen, you may need to sign in once more.</p>
        </DialogContent>
      </Dialog>
      <Dialog open={after} onOpenChange={setAfter}>
        <DialogContent title="Impulse is installed" description="If its icon is not on your Home screen yet, here is how to put it there.">
          <InstallGuide steps={AFTER_INSTALL} />
        </DialogContent>
      </Dialog>
    </>
  )
}
