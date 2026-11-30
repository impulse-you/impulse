// "Add to Home Screen" in Settings. On Android one tap opens the browser's own install dialog; on an iPhone or
// iPad, and on Android browsers without that dialog, it shows the two taps to do it by hand. Not shown once
// Impulse is running from the home screen, nor on a computer that has nothing to offer.
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { EllipsisVertical, PlusSquare, Share, Smartphone } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { askToInstall, useInstall } from '@/lib/install'

function Step({ n, icon, children }: { n: number; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-mist text-ink [&_svg]:size-[18px]" aria-hidden>{icon}</span>
      <span className="text-[15px] leading-snug"><span className="sr-only">Step {n}: </span>{children}</span>
    </li>
  )
}

export function AddToHomeScreen({ added }: { added?: boolean }) {
  const s = useInstall()
  const qc = useQueryClient()
  const [how, setHow] = useState(false)
  // Once it is on their home screen (running from there now, or the install dialog was just accepted), that is
  // remembered for the person, so the offer is gone in the browser too and on their next visit.
  useEffect(() => {
    if (!s.done || added) return
    void api('/me/home-screen', {}).then(() => qc.invalidateQueries({ queryKey: ['me'] })).catch(() => {})
  }, [s.done, added, qc])
  if (s.done || added) return null
  // A computer gets the option only when its browser can install the app; a phone always does.
  if (s.platform === 'other' && !s.canPrompt) return null
  const ios = s.platform === 'ios'
  return (
    <Section title="App">
      <Row icon={<Smartphone />} title="Add to Home Screen" detail="Open Impulse like an app, from its own icon.">
        <Button size="sm" variant="outline" onClick={async () => { if (s.canPrompt) await askToInstall(); else setHow(true) }}>Add</Button>
      </Row>
      <Dialog open={how} onOpenChange={setHow}>
        <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? `This page is open inside another app. Open it in ${ios ? 'Safari' : 'Chrome'} first: tap the menu here and choose "Open in ${ios ? 'Safari' : 'Chrome'}" or "Open in browser".` : undefined}>
          <ol className="space-y-3">
            {ios ? (
              <>
                <Step n={1} icon={<Share />}>Tap <strong className="font-medium">Share</strong> in the bar at the bottom of Safari (or at the top, in other browsers).</Step>
                <Step n={2} icon={<PlusSquare />}>Scroll down and tap <strong className="font-medium">Add to Home Screen</strong>.</Step>
                <Step n={3} icon={<Smartphone />}>Tap <strong className="font-medium">Add</strong>. Impulse appears with your other apps.</Step>
              </>
            ) : (
              <>
                <Step n={1} icon={<EllipsisVertical />}>Tap the <strong className="font-medium">menu</strong> (three dots) in your browser.</Step>
                <Step n={2} icon={<PlusSquare />}>Tap <strong className="font-medium">Add to Home screen</strong> or <strong className="font-medium">Install app</strong>.</Step>
                <Step n={3} icon={<Smartphone />}>Tap <strong className="font-medium">Add</strong>. Impulse appears with your other apps.</Step>
              </>
            )}
          </ol>
          <p className="mt-4 text-sm leading-relaxed text-ink-soft">The first time you open it from the Home Screen, you may need to sign in once more.</p>
        </DialogContent>
      </Dialog>
    </Section>
  )
}
