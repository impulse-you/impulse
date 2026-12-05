// Settings (R14.3 to R14.5): how to reach Impulse, the account, connectors,
// data controls and account management.
import { useState, type InputHTMLAttributes, type ReactNode, useEffect } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, AtSign, Calendar, ChevronDown, Contact, Ellipsis, ExternalLink, FileText, HardDrive, KeyRound, Mail, MessageCircle, Phone, Presentation, Smartphone, SquareCheck, Table, User, Zap } from 'lucide-react'
import { api, type Me } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Row, Section, Tag } from '@/components/ui/card'
import { CopyButton } from '@/components/ui/copy'
import { BrandIcon, hasBrand } from '@/components/brand'
import { formatPhone } from '@/lib/phone'
import { Input } from '@/components/ui/input'
import { Confirm, Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { addPasskey as addPasskeyNow } from '@/components/passkey-offer'
import { ErrorText, LoadError, MenuContent, MenuItem, MenuRoot, MenuTrigger, Progress, Switch } from '@/components/ui/misc'
import { attempt, reason } from '@/components/ui/toast'
import { RowsSkeleton, useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { SayHi } from '@/components/say-hi'
import { AddToHomeScreen } from '@/components/install'
import { NotificationsSection } from '@/components/chat/push-card'
import { DownloadRow, KnowsSection, RemindersSection } from '@/components/your-data'
import { usageNote } from '@/lib/your-data'
import { setThemeChoice, useTheme, type ThemeChoice } from '@/lib/theme'
import { Moon, Sun } from 'lucide-react'
import { connectError } from '@/lib/connect-error'

interface Connector {
  id: string
  name: string
  description: string
  accounts?: string[]
  /** For each account, the parts of it the person allowed Impulse to use (Google: mail, calendar and so on). */
  access?: Record<string, string[]>
  beta: boolean
  available: boolean
  connected: boolean
}

/** The parts of a connected account Impulse can use, as small icons, each with its name for a screen reader or a hover. */
const SERVICES: Record<string, { name: string; icon: typeof Mail }> = {
  mail: { name: 'Gmail', icon: Mail },
  calendar: { name: 'Calendar', icon: Calendar },
  tasks: { name: 'Tasks', icon: SquareCheck },
  drive: { name: 'Drive', icon: HardDrive },
  docs: { name: 'Docs', icon: FileText },
  sheets: { name: 'Sheets', icon: Table },
  slides: { name: 'Slides', icon: Presentation },
  contacts: { name: 'Contacts', icon: Contact },
}
function Access({ services }: { services: string[] }) {
  const shown = services.filter((s) => SERVICES[s])
  if (!shown.length) return null
  return (
    <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1.5 text-good" aria-label="Impulse can use">
      {shown.map((s) => {
        const { name, icon: Icon } = SERVICES[s]!
        return <li key={s} title={name}><Icon className="size-4" aria-hidden /><span className="sr-only">{name}</span></li>
      })}
    </ul>
  )
}

function fmt(n?: string | null) {
  return formatPhone(n)
}

/**
 * A value being changed in place: a labelled field, Save and Cancel. Escape cancels. While it is saving, the
 * button says so and a second press does nothing.
 */
function Edit({ label, initial, onSave, onCancel, before, ...field }: { label: string; initial: string; onSave: (value: string) => Promise<boolean>; onCancel: () => void; before?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="flex w-full items-center gap-2 sm:w-auto"
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        setBusy(true)
        if (!(await onSave(value))) setBusy(false)
      }}
    >
      {before}
      <Input className="h-10 min-w-0 flex-1 sm:w-52 sm:flex-none" aria-label={label} value={value} onChange={(e) => setValue(e.target.value)} autoFocus {...field} />
      <Button size="sm" type="submit" aria-busy={busy}>
        {busy ? 'Saving…' : 'Save'}
      </Button>
      <Button size="sm" type="button" variant="ghost" onClick={onCancel} disabled={busy}>
        Cancel
      </Button>
    </form>
  )
}

/** "Open" on a computer; on a phone a compact arrow, so the number or address beside it has room. */
function Opens({ label = 'Open' }: { label?: string }) {
  return (
    <>
      <span className="max-sm:hidden">{label}</span>
      <ArrowUpRight className="sm:hidden" aria-hidden />
    </>
  )
}

export function Settings() {
  useTitle('Settings')
  const me = useMe()
  const qc = useQueryClient()
  const pk = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ passkeys: Array<{ id: string }>; canAdd: boolean }>('/passkeys') })
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<{ percent: number; over: boolean; slowSeconds?: number }>('/usage') })
  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Connector[] }>('/connectors') })
  const [editing, setEditing] = useState<'name' | 'icloud' | 'limit'>()
  const [addingPasskey, setAddingPasskey] = useState(false)
  const addPasskey = async () => {
    setAddingPasskey(true)
    await addPasskeyNow(qc)
    setAddingPasskey(false)
  }
  const [confirmImported, setConfirmImported] = useState(false)
  const [disconnecting, setDisconnecting] = useState<Connector>()
  const [confirm, setConfirm] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  // Back from connecting an account with an error: one plain line says what happened. It is read once and the
  // address cleaned, so a reload does not say it again.
  const navigate = useNavigate()
  const [connectNotice] = useState(() => connectError(window.location.search))
  useEffect(() => {
    if (connectNotice) void navigate({ to: '/settings', search: {}, replace: true })
  }, [connectNotice, navigate])
  if (!me.data) return null
  const { user, numbers, channels } = me.data
  const wa = channels.find((c) => c.channel === 'whatsapp')
  const cur = user.country === 'IN' ? '₹' : '$'
  const icloud = channels.find((c) => c.channel === 'imessage' && c.address.includes('@'))?.address

  /** Changes something on the account. The page shows the new value at once and puts the old one back if it fails. */
  const change = async (fields: Partial<Me['user']>, done?: string) => {
    const before = qc.getQueryData<Me>(['me'])
    if (before) qc.setQueryData<Me>(['me'], { ...before, user: { ...before.user, ...fields } })
    const ok = await attempt(() => api('/me', fields), done)
    if (!ok && before) qc.setQueryData<Me>(['me'], before)
    void qc.invalidateQueries({ queryKey: ['me'] })
    return ok
  }
  const stopEditing = () => setEditing(undefined)

  return (
    <div className="space-y-10 max-sm:[&>h1+*]:!mt-0">
      {/* On a phone the tab bar already names the page: the title is there for screen readers. */}
      <h1 className="font-serif text-3xl max-sm:sr-only">Settings</h1>
      {connectNotice ? <p role="alert" className="rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-ink-soft">{connectNotice}</p> : null}
      {user.chatted ? null : <SayHi />}
      {/* First thing until Impulse has been installed on a phone once; then last, still there for another phone. */}
      {user.appInstalled ? null : <AddToHomeScreen />}

      <Section title="Contact">
        {/* Shown only when texting that number would reach Impulse (see numbersFor on the server). */}
        {numbers.imessage ? (
          <Row icon={<MessageCircle />} title="Messages" detail={fmt(numbers.imessage)}>
            {numbers.imessage ? <><CopyButton value={numbers.imessage} what="Messages number" /><Button size="sm" variant="outline" asChild><a href={`sms:${numbers.imessage}`} aria-label="Open Messages"><Opens /></a></Button></> : null}
          </Row>
        ) : null}
        {wa && numbers.whatsapp ? (
          <Row icon={<BrandIcon id="whatsapp" />} title="WhatsApp" detail={fmt(numbers.whatsapp)}>
            <CopyButton value={numbers.whatsapp} what="WhatsApp number" />
            <Button size="sm" variant="outline" asChild><a href={`https://wa.me/${numbers.whatsapp.replace(/\D/g, '')}`} aria-label="Open WhatsApp"><Opens /></a></Button>
          </Row>
        ) : null}
        <Row icon={<Mail />} title="Email" detail={user.agentEmail ? <>{user.agentEmail.split('@')[0]}@<wbr />{user.agentEmail.split('@')[1]}</> : '—'}>
          {user.agentEmail ? <><CopyButton value={user.agentEmail} what="email address" /><Button size="sm" variant="outline" asChild><a href={`mailto:${user.agentEmail}`} aria-label="Open Email"><Opens /></a></Button></> : null}
        </Row>
        {numbers.call ? (
          <Row icon={<Phone />} title="Phone call" detail={fmt(numbers.call)}>
            <CopyButton value={numbers.call} what="phone number" />
            {/* As wide as the Open buttons above, so its copy button lines up with theirs. */}
            <Button size="sm" variant="outline" className="sm:min-w-[70px]" asChild><a href={`tel:${numbers.call}`} aria-label="Call Impulse"><Opens label="Call" /></a></Button>
          </Row>
        ) : null}
        <Row icon={<BrandIcon id="telegram" />} title="Telegram" detail={numbers.telegram ? `@${numbers.telegram}` : '—'}>
          {numbers.telegram ? <Button size="sm" variant="outline" asChild><a href={`https://t.me/${numbers.telegram}`} aria-label="Open Telegram"><Opens /></a></Button> : null}
        </Row>
      </Section>

      <Section title="WhatsApp">
        <Row icon={<BrandIcon id="whatsapp" />} title={wa ? 'Connected' : 'Not connected'} detail={wa ? fmt(wa.address) : 'Chat with Impulse on WhatsApp too.'}>
          <Button size="sm" variant="outline" asChild>
            <Link to="/connect/whatsapp" aria-label={wa ? 'Change WhatsApp number' : 'Connect WhatsApp'}>{wa ? 'Change' : 'Connect'}</Link>
          </Button>
        </Row>
      </Section>

      <Section title="Account">
        <Row icon={<User />} title="Name" detail={editing === 'name' ? undefined : user.name} stack={editing === 'name'}>
          {editing === 'name' ? (
            <Edit label="Name" initial={user.name ?? ''} autoComplete="name" required maxLength={80} onCancel={stopEditing} onSave={async (name) => ((await change({ name: name.trim() }, 'Name saved')) ? (stopEditing(), true) : false)} />
          ) : (
            <Button size="sm" variant="outline" aria-label="Change name" onClick={() => setEditing('name')}>Change</Button>
          )}
        </Row>
        <Row icon={<Smartphone />} title="Phone" detail={fmt(user.phone)} />
        <Row icon={<AtSign />} title="iCloud email for iMessage" detail={editing === 'icloud' ? undefined : (icloud ?? 'So iMessages you send from your email reach Impulse.')} stack={editing === 'icloud'}>
          {editing === 'icloud' ? (
            <Edit
              label="iCloud email for iMessage"
              initial={icloud ?? ''}
              type="email"
              autoComplete="email"
              placeholder="you@icloud.com"
              required
              onCancel={stopEditing}
              onSave={async (email) => {
                const ok = await attempt(() => api('/me/icloud', { email }), 'Email saved')
                if (ok) {
                  await qc.invalidateQueries({ queryKey: ['me'] })
                  stopEditing()
                }
                return ok
              }}
            />
          ) : (
            <Button size="sm" variant="outline" aria-label={icloud ? 'Change iCloud email' : 'Add iCloud email'} onClick={() => setEditing('icloud')}>{icloud ? 'Change' : 'Add'}</Button>
          )}
        </Row>
        <Row icon={<Zap />} title="Action Button" detail="Talk to Impulse from your iPhone's Action Button. Press, speak, sent.">
          <Button size="sm" variant="outline" asChild>
            <Link to="/shortcut" aria-label="Set up the Action Button">Set up</Link>
          </Button>
        </Row>
        <Row
          icon={<KeyRound />}
          title="Secure sign-in"
          detail={pk.data?.passkeys.length ? `Passkey set up (${pk.data.passkeys.length})` : pk.data?.canAdd ? 'Sign in with a passkey instead of a code.' : 'Sign in with a passkey. Available once this device has been signed in for 3 days.'}
        >
          {pk.data?.canAdd ? (
            <Button
              size="sm"
              variant="outline"
              aria-busy={addingPasskey}
              aria-label={pk.data.passkeys.length ? 'Add another passkey' : 'Set up a passkey'}
              onClick={() => void addPasskey()}
            >
              {addingPasskey ? 'Waiting…' : pk.data.passkeys.length ? 'Add another' : 'Set up'}
            </Button>
          ) : null}
        </Row>
      </Section>


      <div id="connectors" className="scroll-mt-24">
      <Section title="Connectors" description="You can remove an account at any time.">
        {connectors.data ? (
          <>
            {/* What works today first, with its logo; what is on the way is folded away below, with no logo. */}
            {connectors.data.connectors.filter((c) => c.connected || c.available).map((c) => (
              <div key={c.id}>
                <Row
                  wide
                  icon={hasBrand(c.id) ? <BrandIcon id={c.id} /> : <ExternalLink />}
                  title={<>{c.name}{c.beta ? <Tag>Beta</Tag> : null}</>}
                  detail={c.description}
                >
                  {c.connected ? (
                    // Another account (work and personal), or the same one again to refresh its access.
                    c.id === 'google' ? (
                      <Button size="sm" variant="outline" asChild>
                        <a href={`/api/connect/${c.id}`} aria-label={`Add another ${c.name} account`}>Add account</a>
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" asChild>
                        <a href={`/api/connect/${c.id}`} aria-label={`Reconnect ${c.name}`}>Reconnect</a>
                      </Button>
                    )
                  ) : (
                    <Button size="sm" variant="outline" asChild>
                      <a href={`/api/connect/${c.id}`} aria-label={`Connect ${c.name}`}>Connect</a>
                    </Button>
                  )}
                </Row>
                {c.connected ? (
                  <ul className="pb-2 pl-16 pr-4" aria-label={`Connected ${c.name} accounts`}>
                    {(c.accounts?.length ? c.accounts : ['']).map((a, n) => (
                      <li key={a || n} className="flex min-h-11 items-center justify-between gap-3 border-t border-line/70 first:border-t-0">
                        <div className="min-w-0 py-2">
                          <span className="break-words text-sm">{a ? <>{a.split('@')[0]}@<wbr />{a.split('@')[1]}</> : <span className="font-medium text-good">Connected</span>}{n === 0 && (c.accounts?.length ?? 0) > 1 ? <Tag>Main</Tag> : null}</span>
                          <Access services={c.access?.[a] ?? []} />
                        </div>
                        {/* Removing an account is rare and final for that account: it sits behind a menu, not beside the name. */}
                        <MenuRoot>
                          <MenuTrigger className="grid size-10 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-mist data-[state=open]:bg-mist" aria-label={`More for ${a || c.name}`}>
                            <Ellipsis className="size-4" aria-hidden />
                          </MenuTrigger>
                          <MenuContent>
                            <MenuItem className="text-bad" onSelect={() => setDisconnecting({ ...c, accounts: a ? [a] : [] })}>Remove</MenuItem>
                          </MenuContent>
                        </MenuRoot>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ))}
            {connectors.data.connectors.some((c) => !c.connected && !c.available) ? (
              <details className="group">
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 py-3 text-sm text-ink-soft [&::-webkit-details-marker]:hidden">
                  More coming soon
                  <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
                </summary>
                <ul className="divide-y divide-line/70 border-t border-line/70">
                  {connectors.data.connectors.filter((c) => !c.connected && !c.available).map((c) => (
                    <li key={c.id} className="px-4 py-3">
                      <div className="text-[15px] font-medium">{c.name}<Tag>{c.beta ? 'Beta, coming soon' : 'Coming soon'}</Tag></div>
                      <div className="text-sm leading-relaxed text-ink-soft">{c.description}</div>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </>
        ) : connectors.isError ? (
          <div className="p-3"><LoadError what="connectors" retry={() => void connectors.refetch()} busy={connectors.isFetching} /></div>
        ) : (
          <RowsSkeleton rows={4} bare />
        )}
      </Section>
      </div>

      <Section title="Spend without asking" description="Impulse always shows you the total and waits for your yes. Optionally, let it pay from balances you top up yourself (like your Blinkit wallet or Swiggy Money) without asking, up to a limit per purchase. Cards always ask.">
        <Row title={user.autopayLimit ? `Up to ${cur}${user.autopayLimit.toLocaleString()} per purchase` : 'Off, always ask'} detail="You'll still get a message each time it pays." stack={editing === 'limit'}>
          {editing === 'limit' ? (
            <Edit
              label={`Limit per purchase, in ${cur === '₹' ? 'rupees' : 'dollars'}. 0 turns it off.`}
              initial={String(user.autopayLimit || '')}
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder="0 = off"
              before={<span className="text-sm text-ink-soft" aria-hidden>{cur}</span>}
              onCancel={stopEditing}
              onSave={async (v) => ((await change({ autopayLimit: Number(v.replace(/\D/g, '') || 0) }, 'Limit saved')) ? (stopEditing(), true) : false)}
            />
          ) : (
            <Button size="sm" variant="outline" onClick={() => setEditing('limit')}>{user.autopayLimit ? 'Change limit' : 'Set a limit'}</Button>
          )}
        </Row>
      </Section>

      <RemindersSection />

      <KnowsSection />

      <Section title="Usage" description="Resets at your midnight. Past it, replies slow down but never stop.">
        <div className="space-y-2 p-4">
          <div className="flex justify-between text-sm"><span>Today</span><span className="text-ink-soft">{usage.data ? `${usage.data.percent}% used` : usage.isError ? 'Not available' : '…'}</span></div>
          <Progress value={usage.data?.percent ?? 0} label="Today's allowance used" />
          {usage.data && usageNote(usage.data) ? <p className="text-sm text-ink-soft">{usageNote(usage.data)}</p> : null}
        </div>
      </Section>

      <Section title="Data controls">
        <Row title="Help improve Impulse" detail="Allow your conversations to be used to improve Impulse. Turning this off applies from now on.">
          <Switch checked={user.trainingOptIn} onCheckedChange={(v) => void change({ trainingOptIn: v })} aria-label="Help improve Impulse" />
        </Row>
        <DownloadRow />
      </Section>

      <Section title="Account management">
        <Row title="Delete imported data" detail="Removes what Impulse imported from your connected accounts.">
          <Button size="sm" variant="outline" aria-label="Delete imported data" onClick={() => setConfirmImported(true)}>Delete</Button>
        </Row>
        <Row title="Google data deletion" detail="No deletion requested." />
        <Row title="Delete account" detail="Erases your account, memory, vault and files. This can't be undone.">
          <Dialog onOpenChange={() => (setConfirm(''), setDeleteError(undefined))}>
            <DialogTrigger asChild>
              <Button size="sm" variant="danger">Delete account</Button>
            </DialogTrigger>
            <DialogContent title="Delete your account?" description="Your conversations, memory, vault, connections, pages and files are erased. This can't be undone.">
              <form
                className="space-y-3"
                onSubmit={async (e) => {
                  e.preventDefault()
                  if (confirm !== 'DELETE' || deleting) return
                  setDeleting(true)
                  setDeleteError(undefined)
                  try {
                    await api('/me/delete', { confirm })
                    qc.clear()
                    window.location.href = 'https://impulse.you'
                  } catch (err) {
                    setDeleteError(reason(err))
                    setDeleting(false)
                  }
                }}
              >
                <label className="block space-y-1.5">
                  <span className="block text-sm font-medium text-ink-soft">Type DELETE to confirm</span>
                  <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-invalid={!!deleteError} aria-describedby={deleteError ? 'delete-error' : undefined} />
                </label>
                <ErrorText id="delete-error">{deleteError}</ErrorText>
                <Button type="submit" variant="danger" className="w-full" disabled={confirm !== 'DELETE'} aria-busy={deleting}>
                  {deleting ? 'Deleting…' : 'Delete account'}
                </Button>
              </form>
            </DialogContent>
          </Dialog>
        </Row>
      </Section>
      {user.appInstalled ? <AddToHomeScreen /> : null}
      <NotificationsSection />
      {/* Last, as the owner asked (2026-12-03). */}
      <AppearanceSection />

      <Confirm
        open={!!disconnecting}
        onOpenChange={(o) => !o && setDisconnecting(undefined)}
        title={`Remove ${disconnecting?.accounts?.[0] ?? disconnecting?.name ?? ''}?`}
        description="Impulse stops using this account straight away. You can connect it again at any time."
        action="Remove"
        onConfirm={async () => {
          const account = disconnecting?.accounts?.[0]
          if (disconnecting && (await attempt(() => api(`/connectors/${disconnecting.id}/disconnect`, account ? { account } : {}), `${account ?? disconnecting.name} removed`))) await qc.invalidateQueries({ queryKey: ['connectors'] })
        }}
      />
      <Confirm
        open={confirmImported}
        onOpenChange={setConfirmImported}
        title="Delete imported data?"
        description="What Impulse imported from your connected accounts (mail, calendar and the like) is removed. Your connections stay, and it can be imported again."
        action="Delete"
        onConfirm={async () => {
          if (await attempt(() => api('/me/delete-imported', {}), 'Imported data deleted')) await qc.invalidateQueries()
        }}
      />
    </div>
  )
}

/** Light or dark for the app on this device: the phone's setting (the default), or always light, or always dark. */
function AppearanceSection() {
  const { choice, theme } = useTheme()
  const options: Array<{ value: ThemeChoice; label: string; icon: ReactNode }> = [
    { value: 'system', label: 'System', icon: <Smartphone aria-hidden /> },
    { value: 'light', label: 'Light', icon: <Sun aria-hidden /> },
    { value: 'dark', label: 'Dark', icon: <Moon aria-hidden /> },
  ]
  return (
    <Section title="Appearance">
      <Row icon={theme === 'dark' ? <Moon /> : <Sun />} title="Theme" detail={choice === 'system' ? `Follows your phone, which is ${theme} now.` : `Always ${choice}, on this device.`} stack>
        <div role="radiogroup" aria-label="Theme" className="flex rounded-full border border-line bg-mist p-0.5 text-sm">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={choice === o.value}
              onClick={() => setThemeChoice(o.value)}
              className={'flex h-9 items-center gap-1.5 rounded-full px-3.5 font-medium transition-colors [&_svg]:size-4 ' + (choice === o.value ? 'bg-surface text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}
            >
              {o.icon}
              {o.label}
            </button>
          ))}
        </div>
      </Row>
    </Section>
  )
}
