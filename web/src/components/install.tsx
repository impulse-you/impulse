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
import { askToInstall, browser, onInstallRequest, openAppLink, requestInstall, shouldOffer, shouldOfferOpen, useInstall } from '@/lib/install'
import { Spinner } from '@/components/ui/misc'
import { AFTER_INSTALL, InstallGuide, stepsFor } from '@/components/install-guide'

/** The option itself, first thing in Settings. */
export function AddToHomeScreen({ added }: { added?: boolean }) {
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
  const [showHow, setShowHow] = useState(false)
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
        </DialogContent>
      </Dialog>
      <Dialog open={after} onOpenChange={(open) => { setAfter(open); if (!open) setShowHow(false) }}>
        <DialogContent
          title={s.ready || s.unsure ? 'Impulse is installed' : 'Installing Impulse'}
          description={s.ready ? 'It is on this phone now, with your other apps.' : s.unsure ? 'Open it from your list of apps, or from your Home screen.' : 'Your phone is putting it in place. This can take up to a minute.'}
        >
          {/* Open is offered only once the browser confirms the app is there: before that, a link meant for the
              app finds only browsers and the phone asks which one to use. */}
          {s.ready ? (
            <Button asChild className="w-full"><a href={openAppLink()}>Open Impulse</a></Button>
          ) : s.unsure ? null : (
            <Button className="w-full" disabled aria-busy><Spinner /> Finishing the install…</Button>
          )}
          {showHow || s.unsure ? (
            <div className={s.unsure ? undefined : 'mt-6'}><InstallGuide steps={AFTER_INSTALL} /></div>
          ) : (
            <p className="mt-4 text-sm leading-relaxed text-ink-soft">
              Not on your Home screen? Some phones put new apps only in the list of all apps.{' '}
              <button type="button" className="inline-flex min-h-6 items-center underline underline-offset-4" onClick={() => setShowHow(true)}>See how to put it there</button>
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
