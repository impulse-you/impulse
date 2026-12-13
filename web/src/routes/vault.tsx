// The Vault (R5.1), as plain as Instinct's: Logins, Cards and Personal info, each with a + to add one. Accounts
// Impulse made for you are logins too, so they sit under Logins. Travel profiles and health insurance are personal
// info. An item opens to be edited, as in Instinct's vault (owner, 2026-12-08): its everyday details filled in, a
// saved password or card number only as dots, to type over. Delete is in that popup.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, CreditCard, HeartPulse, KeyRound, MapPin, Phone, Plus, UserRound } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Confirm, Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { LoadError, Spinner } from '@/components/ui/misc'
import { attempt, toast } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { useBackClose } from '@/lib/back'
import { SECTION_OF, VaultForm, kindOf, type Editing, type Kind } from '@/components/vault-forms'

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
  { id: 'login', title: 'Logins', empty: 'No logins saved', holds: ['login', 'agent'] },
  { id: 'card', title: 'Cards', empty: 'No cards saved', holds: ['card'] },
  { id: 'personal', title: 'Personal info', empty: 'No personal info saved', holds: ['personal', 'insurance'] },
] as const

const ICON = { login: KeyRound, agent: KeyRound, card: CreditCard, personal: UserRound, address: MapPin, phone: Phone, insurance: HeartPulse } as const

/** What a personal info item is, from the fields it holds: an address, a phone number, or someone's details. */
const iconOf = (i: Item) => (i.section !== 'personal' ? ICON[i.section] : i.fields.includes('name') || i.fields.includes('date_of_birth') ? ICON.personal : i.fields.includes('address_line1') ? ICON.address : i.fields.includes('phone') ? ICON.phone : ICON.personal)

/** What each popup is called. */
const TITLE: Record<Kind, string> = { login: 'Add login', card: 'Add card', address: 'Add address', phone: 'Add phone', personal: 'Add details', insurance: 'Add health insurance' }

/** What the + under Personal info can add. */
const PERSONAL: { kind: Kind; title: string }[] = [
  { kind: 'address', title: 'Address' },
  { kind: 'phone', title: 'Phone' },
  { kind: 'insurance', title: 'Health insurance' },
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
  // The item opened to edit, and what its form starts from (asked for when it opens, never cached: it is the vault).
  const [editing, setEditing] = useState<Item>()
  const opened = useQuery({ queryKey: ['vault-item', editing?.id], enabled: !!editing, gcTime: 0, staleTime: 0, queryFn: () => api<Editing & { section: string }>(`/vault/${editing!.id}`) })
  const close = () => {
    setOpen(undefined)
    setKind(undefined)
  }
  // Back closes the newest thing first: a form chosen under Personal info goes back to the choice, then the popup
  // closes, then Back leaves the page.
  useBackClose(!!open, close)
  useBackClose(open === 'personal' && !!kind, () => setKind(undefined))
  useBackClose(!!editing, () => setEditing(undefined))
  useBackClose(!!removing, () => setRemoving(undefined))
  return (
    <div className="space-y-10">
      {/* On a phone the tab bar already names the page. */}
      <h1 className="font-serif text-title max-sm:sr-only">Vault</h1>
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
                          <button key={p.kind} type="button" className="flex min-h-12 w-full items-center gap-3 rounded-card px-2 py-2 text-left hover:bg-mist" onClick={() => setKind(p.kind)}>
                            <Icon className="size-5 shrink-0 text-ink-soft" aria-hidden />
                            <span className="min-w-0 flex-1">{p.title}</span>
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
                  <button key={i.id} type="button" className="block w-full text-left transition-colors hover:bg-mist/60 active:bg-mist/60" aria-label={`Open ${i.label}`} onClick={() => setEditing(i)}>
                    <Row icon={<Icon />} title={i.label} detail={detailOf(i)}>
                      <ChevronRight className="size-5 text-ink-faint" aria-hidden />
                    </Row>
                  </button>
                )
              })
            ) : (
              <Empty>{s.empty}</Empty>
            )}
          </Section>
        )
      })}
      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(undefined)}>
        <DialogContent title={editing?.label ?? 'Item'} top>
          {opened.data && editing ? (
            <VaultForm
              key={editing.id}
              kind={kindOf(opened.data.section, opened.data.fields)}
              editing={opened.data}
              onCancel={() => setEditing(undefined)}
              onDelete={() => {
                const item = editing
                setEditing(undefined)
                setRemoving(item)
              }}
              onSave={async (v) => {
                await api(`/vault/${editing.id}`, v, 'PUT')
                await qc.invalidateQueries({ queryKey: ['vault'] })
                setEditing(undefined)
                toast('Saved to your vault')
              }}
            />
          ) : opened.isError ? (
            <LoadError what="this item" retry={() => void opened.refetch()} busy={opened.isFetching} />
          ) : (
            <div className="flex justify-center py-10"><Spinner /></div>
          )}
        </DialogContent>
      </Dialog>
      <Confirm
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(undefined)}
        title={`Delete ${removing?.label ?? 'this'}?`}
        description="This removes it from your vault. Impulse will no longer be able to fill it in."
        action="Delete"
        onConfirm={async () => {
          if (removing && (await attempt(() => api(`/vault/${removing.id}`, undefined, 'DELETE'), 'Deleted'))) await qc.invalidateQueries({ queryKey: ['vault'] })
        }}
      />
    </div>
  )
}
