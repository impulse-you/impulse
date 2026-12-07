// The Vault (R5.1), as plain as Instinct's: Logins, Cards and Personal info, each with a + to add one. Accounts
// Impulse made for you are logins too, so they sit under Logins. Travel profiles and health insurance are personal
// info. Items can be deleted.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CreditCard, HeartPulse, KeyRound, MapPin, Phone, Plane, Plus, Trash2, UserRound } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Confirm, Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { LoadError } from '@/components/ui/misc'
import { attempt, toast } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { useBackClose } from '@/lib/back'
import { SECTION_OF, VaultForm, type Kind } from '@/components/vault-forms'

type Stored = (typeof SECTION_OF)[Kind] | 'agent'
interface Item {
  id: string
  section: Stored
  label: string
  hint: string | null
  sites: string[]
  /** The fields that hold a value, by name only. */
  fields: string[]
}

/** The three sections, and the kinds of item each holds. */
const SECTIONS = [
  { id: 'login', title: 'Logins', empty: 'No logins saved.', holds: ['login', 'agent'] },
  { id: 'card', title: 'Cards', empty: 'No cards saved.', holds: ['card'] },
  { id: 'personal', title: 'Personal info', empty: 'No personal info saved.', holds: ['personal', 'travel', 'insurance'] },
] as const

const ICON = { login: KeyRound, agent: KeyRound, card: CreditCard, personal: UserRound, address: MapPin, phone: Phone, travel: Plane, insurance: HeartPulse } as const

/** What a personal info item is, from the fields it holds: an address, a phone number, or someone's details. */
const iconOf = (i: Item) => (i.section !== 'personal' ? ICON[i.section] : i.fields.includes('name') || i.fields.includes('date_of_birth') ? ICON.personal : i.fields.includes('address_line1') ? ICON.address : i.fields.includes('phone') ? ICON.phone : ICON.personal)

/** What each popup is called. */
const TITLE: Record<Kind, string> = { login: 'Add login', card: 'Add card', address: 'Add address', phone: 'Add phone number', personal: 'Add someone else', travel: 'Add travel details', insurance: 'Add health insurance' }

/** What the + under Personal info can add. */
const PERSONAL: { kind: Kind; title: string; detail: string }[] = [
  { kind: 'address', title: 'Address', detail: 'Home, office or anywhere you get things delivered' },
  { kind: 'phone', title: 'Phone number', detail: 'Another number of yours, like a work phone' },
  { kind: 'personal', title: 'Someone you book for', detail: 'Their name and date of birth, like Mum' },
  { kind: 'travel', title: 'Travel', detail: 'Seat, meal, passport and loyalty numbers' },
  { kind: 'insurance', title: 'Health insurance', detail: 'Insurer, plan and member ID' },
]

function detailOf(i: Item): string | undefined {
  const hint = i.hint ?? (i.sites.join(', ') || undefined)
  // Accounts Impulse opened for you say so, so you know where they came from.
  return i.section === 'agent' ? ['Made by Impulse', hint].filter(Boolean).join(' · ') : hint
}

export function Vault() {
  useTitle('Vault')
  const qc = useQueryClient()
  const items = useQuery({ queryKey: ['vault'], queryFn: () => api<{ items: Item[] }>('/vault') })
  // Which section's popup is open, and under Personal info which kind was chosen in it.
  const [open, setOpen] = useState<(typeof SECTIONS)[number]['id']>()
  const [kind, setKind] = useState<Kind>()
  const [removing, setRemoving] = useState<Item>()
  const close = () => {
    setOpen(undefined)
    setKind(undefined)
  }
  // Back closes the newest thing first: a form chosen under Personal info goes back to the choice, then the popup
  // closes, then Back leaves the page.
  useBackClose(!!open, close)
  useBackClose(open === 'personal' && !!kind, () => setKind(undefined))
  useBackClose(!!removing, () => setRemoving(undefined))
  return (
    <div className="space-y-10">
      {/* On a phone the tab bar already names the page. */}
      <h1 className="font-serif text-3xl max-sm:sr-only">Vault</h1>
      {items.isError && !items.data ? <LoadError what="your vault" retry={() => void items.refetch()} busy={items.isFetching} /> : null}
      {SECTIONS.map((s) => {
        const list = (items.data?.items ?? []).filter((i) => (s.holds as readonly Stored[]).includes(i.section))
        const form: Kind | undefined = s.id === 'personal' ? kind : s.id
        return (
          <Section
            key={s.id}
            title={s.title}
            action={
              <Dialog open={open === s.id} onOpenChange={(o) => (o ? setOpen(s.id) : close())}>
                <DialogTrigger asChild>
                  <Button size="icon" variant="ghost" className="size-10" aria-label={s.id === 'login' ? 'Add a login' : s.id === 'card' ? 'Add a card' : 'Add personal info'}>
                    <Plus aria-hidden />
                  </Button>
                </DialogTrigger>
                <DialogContent title={form ? TITLE[form] : 'Add personal info'} top={!!form}>
                  {form ? (
                    <VaultForm
                      key={form}
                      kind={form}
                      onCancel={close}
                      onSave={async (v) => {
                        await api('/vault', { section: SECTION_OF[form], ...v })
                        await qc.invalidateQueries({ queryKey: ['vault'] })
                        close()
                        toast('Saved to your vault')
                      }}
                    />
                  ) : (
                    <div className="-mx-2 space-y-1">
                      {PERSONAL.map((p) => {
                        const Icon = ICON[p.kind]
                        return (
                          <button key={p.kind} type="button" className="flex min-h-14 w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-mist" onClick={() => setKind(p.kind)}>
                            <Icon className="size-5 shrink-0 text-ink-soft" aria-hidden />
                            <span className="min-w-0 flex-1">
                              <span className="block">{p.title}</span>
                              <span className="block text-sm text-ink-soft">{p.detail}</span>
                            </span>
                            <ChevronRight className="size-4 shrink-0 text-ink-faint" aria-hidden />
                          </button>
                        )
                      })}
                    </div>
                  )}
                </DialogContent>
              </Dialog>
            }
          >
            {!items.data && !items.isError ? (
              <RowsSkeleton rows={1} bare />
            ) : list.length ? (
              list.map((i) => {
                const Icon = iconOf(i)
                return (
                  <Row key={i.id} icon={<Icon />} title={i.label} detail={detailOf(i)}>
                    <Button size="icon" variant="ghost" className="size-10" aria-label={`Delete ${i.label}`} onClick={() => setRemoving(i)}>
                      <Trash2 aria-hidden />
                    </Button>
                  </Row>
                )
              })
            ) : (
              <Empty>{s.empty}</Empty>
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
