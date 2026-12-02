// The one-time "Add a passkey" offer (R14.16). It lived in Settings while the app opened there; the app now
// opens on Chat, so it is offered wherever the person lands in the workspace, with the same rule: once on
// each device, when this device may add one and can make one (see lib/passkey).
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { attempt } from '@/components/ui/toast'
import { canMakePasskey, markOffered, offerPasskey, wasOffered } from '@/lib/passkey'

/** Makes a passkey on this device. Loaded when it is needed, not with the page. */
export async function addPasskey(qc: ReturnType<typeof useQueryClient>) {
  await attempt(async () => {
    const { startRegistration } = await import('@simplewebauthn/browser')
    const options = await api<Parameters<typeof startRegistration>[0]['optionsJSON']>('/passkeys/options', {})
    await api('/passkeys/verify', await startRegistration({ optionsJSON: options }))
    await qc.invalidateQueries({ queryKey: ['passkeys'] })
  }, 'Passkey added')
}

export function PasskeyOffer() {
  const qc = useQueryClient()
  const pk = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ passkeys: Array<{ id: string }>; canAdd: boolean }>('/passkeys') })
  const [offer, setOffer] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let live = true
    if (!pk.data) return
    void canMakePasskey().then((can) => {
      if (live && offerPasskey(pk.data, { canMakePasskey: can, offered: wasOffered() })) setOffer(true)
    })
    return () => void (live = false)
  }, [pk.data])
  const answered = () => {
    markOffered()
    setOffer(false)
  }
  return (
    <Dialog open={offer} onOpenChange={(open) => !open && answered()}>
      <DialogContent title="Add a passkey" description="Sign in faster with your face, fingerprint or device lock. Your account stays safe even if someone takes over your number.">
        <div className="flex flex-col gap-2">
          <Button size="lg" className="w-full" aria-busy={busy} onClick={() => (answered(), setBusy(true), void addPasskey(qc).finally(() => setBusy(false)))}>
            Create passkey
          </Button>
          <Button size="lg" variant="outline" className="w-full" onClick={answered}>
            Not now
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
