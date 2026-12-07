// Installing Impulse. Settings no longer offers it (owner, 2026-12-08), so nothing asks for the dialogs below today;
// they stay with lib/install.ts so an install option can come back in one change. Opening Impulse as the app is
// still recorded on the account, for the admin dashboard.
// Android installs the app in one tap, through the browser's own dialog, and a toast says it is done. An iPhone
// or iPad has no such dialog, so it is shown a real recording of doing it by hand (install-guide.tsx).
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toast'
import { api } from '@/lib/api'
import { askToInstall, browser, noDialogNote, onInstallRequest, useInstall } from '@/lib/install'
import { InstallGuide } from '@/components/install-guide'

/** The option itself. Settings decides where it sits. */
/** The demo dialog, mounted once for the whole workspace. */
export function InstallDialogs({ installed }: { installed?: boolean }) {
  const s = useInstall()
  const [how, setHow] = useState(false)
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
    // Android: the browser's own dialog, then a toast. Without one, say why.
    if (!s.canPrompt) return toast(noDialogNote())
    if (await askToInstall()) toast('Impulse is installed. Open it from your apps.')
  }), [s.canPrompt, s.platform])
  return (
    <Dialog open={how} onOpenChange={setHow}>
      <DialogContent title="Add Impulse to your Home Screen" description={s.inApp ? 'This page is open inside another app. Open it in Safari first. Tap the menu here and choose "Open in Safari" or "Open in browser".' : undefined}>
        <InstallGuide browser={browser()} />
      </DialogContent>
    </Dialog>
  )
}
