// Settings (R14.3 to R14.5): how to reach Impulse, the account, connectors,
// data controls and account management.
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { api } from '@/lib/api'
import { startRegistration } from '@simplewebauthn/browser'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { ErrorText, Progress, Switch } from '@/components/ui/misc'
import { useMe } from '@/components/shell'

interface Connector {
  id: string
  name: string
  description: string
  beta: boolean
  available: boolean
  connected: boolean
}

function fmt(n?: string) {
  if (!n) return '—'
  const d = n.replace(/\D/g, '')
  return d.length === 11 && d.startsWith('1') ? `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}` : n
}

export function Settings() {
  const me = useMe()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const pk = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ passkeys: Array<{ id: string }>; canAdd: boolean }>('/passkeys') })
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<{ percent: number; over: boolean }>('/usage') })
  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Connector[] }>('/connectors') })
  const [editName, setEditName] = useState<string>()
  const [editIcloud, setEditIcloud] = useState<string>()
  const [editLimit, setEditLimit] = useState<string>()
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string>()
  if (!me.data) return null
  const { user, numbers, channels } = me.data
  const wa = channels.find((c) => c.channel === 'whatsapp')
  const cur = user.country === 'IN' ? '₹' : '$'
  const icloud = channels.find((c) => c.channel === 'imessage' && c.address.includes('@'))?.address
  const save = async (b: Record<string, unknown>) => {
    await api('/me', b)
    await qc.invalidateQueries({ queryKey: ['me'] })
  }
  return (
    <div className="space-y-10">
      <h1 className="font-serif text-3xl">Settings</h1>

      <Section title="Contact" description="Ways to reach your Impulse.">
        <Row title="Messages" detail={fmt(numbers.imessage)}>
          {numbers.imessage ? <Button size="sm" variant="outline" asChild><a href={`sms:${numbers.imessage}`}>Open</a></Button> : null}
        </Row>
        {wa && numbers.whatsapp ? (
          <Row title="WhatsApp" detail={fmt(numbers.whatsapp)}>
            <Button size="sm" variant="outline" asChild><a href={`https://wa.me/${numbers.whatsapp.replace(/\D/g, '')}`}>Open</a></Button>
          </Row>
        ) : null}
        <Row title="Email" detail={user.agentEmail ?? '—'}>
          {user.agentEmail ? <Button size="sm" variant="outline" asChild><a href={`mailto:${user.agentEmail}`}>Open</a></Button> : null}
        </Row>
        {numbers.call ? (
          <Row title="Phone call" detail={fmt(numbers.call)}>
            <Button size="sm" variant="outline" asChild><a href={`tel:${numbers.call}`}>Call</a></Button>
          </Row>
        ) : null}
        <Row title="Telegram" detail={numbers.telegram ? `@${numbers.telegram}` : '—'}>
          {numbers.telegram ? <Button size="sm" variant="outline" asChild><a href={`https://t.me/${numbers.telegram}`}>Open</a></Button> : null}
        </Row>
      </Section>

      <Section title="WhatsApp">
        <Row title={wa ? 'Connected' : 'Not connected'} detail={wa ? fmt(wa.address) : 'Chat with Impulse on WhatsApp too.'}>
          <Button size="sm" variant="outline" onClick={() => navigate({ to: '/connect/whatsapp' })}>
            {wa ? 'Change' : 'Connect'}
          </Button>
        </Row>
      </Section>

      <Section title="Account">
        <Row title="Name" detail={editName === undefined ? user.name : undefined}>
          {editName === undefined ? (
            <Button size="sm" variant="outline" onClick={() => setEditName(user.name ?? '')}>Change</Button>
          ) : (
            <form className="flex gap-2" onSubmit={async (e) => (e.preventDefault(), await save({ name: editName }), setEditName(undefined))}>
              <Input className="h-9 w-48" value={editName} onChange={(e) => setEditName(e.target.value)} autoFocus />
              <Button size="sm" type="submit">Save</Button>
            </form>
          )}
        </Row>
        <Row title="Phone" detail={fmt(user.phone)} />
        <Row title="iCloud email for iMessage" detail={icloud ?? 'So iMessages you send from your email reach Impulse.'}>
          {editIcloud === undefined ? (
            <Button size="sm" variant="outline" onClick={() => setEditIcloud('')}>{icloud ? 'Change' : 'Add'}</Button>
          ) : (
            <form className="flex gap-2" onSubmit={async (e) => (e.preventDefault(), await api('/me/icloud', { email: editIcloud }), await qc.invalidateQueries({ queryKey: ['me'] }), setEditIcloud(undefined))}>
              <Input className="h-9 w-56" type="email" value={editIcloud} onChange={(e) => setEditIcloud(e.target.value)} placeholder="you@icloud.com" autoFocus />
              <Button size="sm" type="submit">Save</Button>
            </form>
          )}
        </Row>
        <Row title="Action Button" detail="Press, speak, sent: talk to Impulse from your iPhone's Action Button.">
          <Button size="sm" variant="outline" onClick={() => navigate({ to: '/shortcut' })}>Set up</Button>
        </Row>
        <Row
          title="Secure sign-in"
          detail={pk.data?.passkeys.length ? `Passkey set up (${pk.data.passkeys.length})` : pk.data?.canAdd ? 'Sign in with a passkey instead of a code.' : 'Sign in with a passkey. Available once this device has been signed in for 3 days.'}
        >
          {pk.data?.canAdd ? (
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                try {
                  const options = await api<Parameters<typeof startRegistration>[0]['optionsJSON']>('/passkeys/options', {})
                  await api('/passkeys/verify', await startRegistration({ optionsJSON: options }))
                  await qc.invalidateQueries({ queryKey: ['passkeys'] })
                } catch (e) {
                  setError((e as Error).message)
                }
              }}
            >
              {pk.data.passkeys.length ? 'Add another' : 'Set up'}
            </Button>
          ) : null}
        </Row>
      </Section>

      <Section title="Connectors" description="Let Impulse use your accounts. You can disconnect any time.">
        {(connectors.data?.connectors ?? []).map((c) => (
          <Row key={c.id} title={<>{c.name}{c.beta ? <span className="ml-2 rounded-full bg-mist px-2 py-0.5 text-xs text-ink-soft">Beta</span> : null}</>} detail={c.description}>
            {c.connected ? (
              <span className="text-sm text-good">Connected</span>
            ) : (
              <Button size="sm" variant="outline" disabled={!c.available} onClick={() => (window.location.href = `/api/connect/${c.id}`)}>
                {c.available ? 'Connect' : 'Soon'} {c.available ? <ExternalLink /> : null}
              </Button>
            )}
          </Row>
        ))}
      </Section>

      <Section title="Spend without asking" description="Impulse always shows you the total and waits for your yes. Optionally, let it pay from balances you top up yourself (like your Blinkit wallet or Swiggy Money) without asking, up to a limit per purchase. Cards always ask.">
        <Row title={user.autopayLimit ? `Up to ${cur}${user.autopayLimit.toLocaleString()} per purchase` : 'Off: always ask'} detail="You'll still get a message each time it pays.">
          {editLimit === undefined ? (
            <Button size="sm" variant="outline" onClick={() => setEditLimit(String(user.autopayLimit || ''))}>{user.autopayLimit ? 'Change' : 'Set a limit'}</Button>
          ) : (
            <form className="flex items-center gap-2" onSubmit={async (e) => (e.preventDefault(), await save({ autopayLimit: Number(editLimit || 0) }), setEditLimit(undefined))}>
              <span className="text-sm text-ink-soft">{cur}</span>
              <Input className="h-9 w-28" inputMode="numeric" value={editLimit} onChange={(e) => setEditLimit(e.target.value.replace(/\D/g, ''))} placeholder="0 = off" autoFocus />
              <Button size="sm" type="submit">Save</Button>
            </form>
          )}
        </Row>
      </Section>

      <Section title="Usage" description="A daily allowance that resets at your midnight.">
        <div className="space-y-2 p-4">
          <div className="flex justify-between text-sm"><span>Today</span><span className="text-ink-soft">{usage.data ? `${usage.data.percent}% used` : ''}</span></div>
          <Progress value={usage.data?.percent ?? 0} />
          {usage.data?.over ? <p className="text-sm text-ink-soft">Paused until midnight. Messages you send now are answered then.</p> : null}
        </div>
      </Section>

      <Section title="Data controls">
        <Row title="Help improve Impulse" detail="Allow your conversations to be used to improve Impulse. Turning this off applies from now on.">
          <Switch checked={user.trainingOptIn} onCheckedChange={(v) => void save({ trainingOptIn: v })} aria-label="Help improve Impulse" />
        </Row>
      </Section>

      <Section title="Account management">
        <Row title="Delete imported data" detail="Removes what Impulse imported from your connected accounts.">
          <Button size="sm" variant="outline" onClick={async () => (await api('/me/delete-imported', {}), await qc.invalidateQueries())}>Delete</Button>
        </Row>
        <Row title="Google data deletion" detail="No deletion requested." />
        <Row title="Delete account" detail="Erases your account, memory, vault and files. This can't be undone.">
          <Dialog>
            <DialogTrigger asChild>
              <Button size="sm" variant="danger">Delete account</Button>
            </DialogTrigger>
            <DialogContent title="Delete your account?" description="Your conversations, memory, vault, connections, pages and files are erased. Type DELETE to confirm.">
              <div className="space-y-3">
                <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="DELETE" />
                <ErrorText>{error}</ErrorText>
                <Button
                  variant="danger"
                  className="w-full"
                  disabled={confirm !== 'DELETE'}
                  onClick={async () => {
                    try {
                      await api('/me/delete', { confirm })
                      qc.clear()
                      window.location.href = 'https://impulse.you'
                    } catch (e) {
                      setError((e as Error).message)
                    }
                  }}
                >
                  Delete account
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </Row>
      </Section>
    </div>
  )
}
