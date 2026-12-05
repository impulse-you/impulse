// The Vault (R5.1): Logins, Cards, Personal info, Travel and Health insurance
// (added by you) and Agent items (accounts Impulse made for you). Items can be
// deleted.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CreditCard, KeyRound, Bot, HeartPulse, Plane, Plus, Trash2, UserRound } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Confirm, Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { LoadError } from '@/components/ui/misc'
import { attempt, toast } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { VaultForm, type Kind } from '@/components/vault-forms'

interface Item {
  id: string
  section: 'login' | 'card' | 'personal' | 'travel' | 'insurance' | 'agent'
  label: string
  hint: string | null
  sites: string[]
}

const SECTIONS = [
  { id: 'login', title: 'Logins', description: 'Sites Impulse can sign in to for you.', icon: KeyRound },
  { id: 'card', title: 'Cards', description: 'Saving a card never authorises a purchase. You approve each one.', icon: CreditCard },
  { id: 'personal', title: 'Personal info', description: 'Addresses and details for forms and deliveries.', icon: UserRound },
  { id: 'travel', title: 'Travel', description: 'Seats, meals, loyalty and passport details, used for every booking.', icon: Plane },
  { id: 'insurance', title: 'Health insurance', description: 'For booking doctors in your network, for you or your family.', icon: HeartPulse },
  { id: 'agent', title: 'Agent items', description: 'Accounts Impulse created for you. They stay yours.', icon: Bot },
] as const

export function Vault() {
  useTitle('Vault')
  const qc = useQueryClient()
  const items = useQuery({ queryKey: ['vault'], queryFn: () => api<{ items: Item[] }>('/vault') })
  const [open, setOpen] = useState<Kind>()
  const [removing, setRemoving] = useState<Item>()
  return (
    <div className="space-y-10">
      <div>
        {/* On a phone the tab bar already names the page; the reassurance stays in view. */}
        <h1 className="font-serif text-3xl max-sm:sr-only">Vault</h1>
        <p className="mt-1 leading-relaxed text-ink-soft">Encrypted. Impulse fills these into sites for you, and it never sees or repeats them.</p>
      </div>
      {items.isError && !items.data ? <LoadError what="your vault" retry={() => void items.refetch()} busy={items.isFetching} /> : null}
      {SECTIONS.map((s) => {
        const list = (items.data?.items ?? []).filter((i) => i.section === s.id)
        const what = ({ login: 'a login', card: 'a card', personal: 'personal info', travel: 'a traveller', insurance: 'insurance', agent: '' } as const)[s.id]
        return (
          <Section
            key={s.id}
            title={s.title}
            description={s.description}
            action={
              s.id === 'agent' ? undefined : (
                <Dialog open={open === s.id} onOpenChange={(o) => setOpen(o ? (s.id as Kind) : undefined)}>
                  <DialogTrigger asChild>
                    <Button size="sm" variant="outline" aria-label={`Add ${what}`}><Plus aria-hidden /> Add</Button>
                  </DialogTrigger>
                  <DialogContent title={`Add ${what}`}>
                    <VaultForm
                      kind={s.id as Kind}
                      onSave={async (v) => {
                        await api('/vault', { section: s.id, ...v })
                        await qc.invalidateQueries({ queryKey: ['vault'] })
                        setOpen(undefined)
                        toast('Saved to your vault')
                      }}
                    />
                  </DialogContent>
                </Dialog>
              )
            }
          >
            {!items.data && !items.isError ? (
              <RowsSkeleton rows={1} bare />
            ) : list.length ? (
              list.map((i) => (
                <Row key={i.id} icon={<s.icon />} title={i.label} detail={i.hint ?? i.sites.join(', ')}>
                  <Button size="icon" variant="ghost" className="size-10" aria-label={`Delete ${i.label}`} onClick={() => setRemoving(i)}>
                    <Trash2 aria-hidden />
                  </Button>
                </Row>
              ))
            ) : (
              <Empty>{s.id === 'agent' ? 'None yet.' : 'Nothing saved yet.'}</Empty>
            )}
          </Section>
        )
      })}
      <Confirm
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        title={`Delete ${removing?.label ?? 'this'}?`}
        description="It is removed from your vault, and Impulse can no longer use it. This can't be undone."
        action="Delete"
        onConfirm={async () => {
          if (removing && (await attempt(() => api(`/vault/${removing.id}`, undefined, 'DELETE'), 'Deleted'))) await qc.invalidateQueries({ queryKey: ['vault'] })
        }}
      />
    </div>
  )
}
