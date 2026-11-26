// The Vault (R5.1): Logins, Cards, Personal info (added by you) and Agent
// items (accounts Impulse made for you). Items can be deleted.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CreditCard, KeyRound, Bot, Plus, Trash2, UserRound } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { VaultForm, type Kind } from '@/components/vault-forms'

interface Item {
  id: string
  section: 'login' | 'card' | 'personal' | 'agent'
  label: string
  hint: string | null
  sites: string[]
}

const SECTIONS = [
  { id: 'login', title: 'Logins', description: 'Sites Impulse can sign in to for you.', icon: KeyRound },
  { id: 'card', title: 'Cards', description: 'Saving a card never authorises a purchase: you approve each one.', icon: CreditCard },
  { id: 'personal', title: 'Personal info', description: 'Addresses and details for forms and deliveries.', icon: UserRound },
  { id: 'agent', title: 'Agent items', description: 'Accounts Impulse created for you. They stay yours.', icon: Bot },
] as const

export function Vault() {
  const qc = useQueryClient()
  const items = useQuery({ queryKey: ['vault'], queryFn: () => api<{ items: Item[] }>('/vault') })
  const [open, setOpen] = useState<Kind>()
  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-serif text-3xl">Vault</h1>
        <p className="mt-1 text-ink-soft">Encrypted. Impulse fills these into sites for you; it never sees or repeats them.</p>
      </div>
      {SECTIONS.map((s) => {
        const list = (items.data?.items ?? []).filter((i) => i.section === s.id)
        return (
          <Section
            key={s.id}
            title={s.title}
            description={s.description}
            action={
              s.id === 'agent' ? undefined : (
                <Dialog open={open === s.id} onOpenChange={(o) => setOpen(o ? (s.id as Kind) : undefined)}>
                  <DialogTrigger asChild>
                    <Button size="sm" variant="outline"><Plus /> Add</Button>
                  </DialogTrigger>
                  <DialogContent title={`Add ${s.id === 'login' ? 'a login' : s.id === 'card' ? 'a card' : 'personal info'}`}>
                    <VaultForm
                      kind={s.id as Kind}
                      onSave={async (v) => {
                        await api('/vault', { section: s.id, ...v })
                        await qc.invalidateQueries({ queryKey: ['vault'] })
                        setOpen(undefined)
                      }}
                    />
                  </DialogContent>
                </Dialog>
              )
            }
          >
            {list.length ? (
              list.map((i) => (
                <Row key={i.id} title={<span className="flex items-center gap-2"><s.icon className="size-4 text-ink-faint" />{i.label}</span>} detail={i.hint ?? i.sites.join(', ')}>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Delete ${i.label}`}
                    onClick={async () => {
                      if (!confirm(`Delete ${i.label}?`)) return
                      await api(`/vault/${i.id}`, undefined, 'DELETE')
                      await qc.invalidateQueries({ queryKey: ['vault'] })
                    }}
                  >
                    <Trash2 />
                  </Button>
                </Row>
              ))
            ) : (
              <Empty>{s.id === 'agent' ? 'Nothing yet.' : 'Nothing saved yet.'}</Empty>
            )}
          </Section>
        )
      })}
    </div>
  )
}
