// Settings' own pages, each opened from its row on Settings (routes/settings.tsx), as Instinct's settings open
// theirs: Settings itself keeps only what people need often (owner, 2026-12-05: "keep it clean, use sub-menus").
// Each has an address of its own, so Back (a phone's, an iPhone's edge swipe, the browser's, or the arrow at the
// top of the page) goes back to Settings where it was left.
//
// A new page is a component here, a line in main.tsx's list of Settings' pages, and a row on Settings.
import { useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Link, useRouter, useRouterState } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, AtSign, ChevronLeft, KeyRound, Moon, Smartphone, Sun, User, Zap } from 'lucide-react'
import { api, type Me } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, Empty, Row, Section } from '@/components/ui/card'
import { BrandIcon } from '@/components/brand'
import { formatPhone } from '@/lib/phone'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { addPasskey as addPasskeyNow } from '@/components/passkey-offer'
import { ErrorText, Progress, Switch } from '@/components/ui/misc'
import { attempt, reason } from '@/components/ui/toast'
import { useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { habits } from '@/lib/habits'
import { NotificationsRow, notificationsOffered } from '@/components/chat/push-card'
import { DownloadRow, Knows, Reminders } from '@/components/your-data'
import { usageNote } from '@/lib/your-data'
import { setThemeChoice, useTheme, type ThemeChoice } from '@/lib/theme'

/**
 * The way back to Settings. Opened from its row, Settings is the step beneath, so the arrow is Back itself and
 * Settings comes back where it was. Opened any other way (a link in a message, a reload of a page reached some
 * other way), it goes to Settings in this page's place, so a Back from there does not return here.
 */
function BackToSettings() {
  const router = useRouter()
  const fromRow = useRouterState({ select: (s) => !!s.location.state.fromSettings })
  // The phone's own arrow: a chevron on an iPhone, an arrow on Android and a computer.
  const Icon = habits() === 'ios' ? ChevronLeft : ArrowLeft
  return (
    <Link
      to="/settings"
      replace
      aria-label="Back to Settings"
      className="grid size-10 shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-mist active:bg-mist"
      onClick={(e) => {
        if (!fromRow || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        router.history.back()
      }}
    >
      <Icon className="size-6" aria-hidden />
    </Link>
  )
}

/** One of Settings' pages: the way back and its title, a line on what it is for, then what it holds. */
function SettingsPage({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  useTitle(title)
  return (
    <div className="space-y-6">
      <div>
        {/* The arrow's own padding sits outside the page's edge, so its icon lines up with the cards below. */}
        <div className="-ml-2.5 flex items-center gap-1">
          <BackToSettings />
          <h1 className="font-serif text-2xl sm:text-3xl">{title}</h1>
        </div>
        {description ? <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{description}</p> : null}
      </div>
      <div className="space-y-10">{children}</div>
    </div>
  )
}

/** Changes something on the account. The page shows the new value at once and puts the old one back if it fails. */
function useChange() {
  const qc = useQueryClient()
  return async (fields: Partial<Me['user']>, done?: string) => {
    const before = qc.getQueryData<Me>(['me'])
    if (before) qc.setQueryData<Me>(['me'], { ...before, user: { ...before.user, ...fields } })
    const ok = await attempt(() => api('/me', fields), done)
    if (!ok && before) qc.setQueryData<Me>(['me'], before)
    void qc.invalidateQueries({ queryKey: ['me'] })
    return ok
  }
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

/** Account: who they are to Impulse, the apps they reach it from, and how they sign in. */
export function AccountPage() {
  const me = useMe()
  const qc = useQueryClient()
  const change = useChange()
  const pk = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ passkeys: Array<{ id: string }>; canAdd: boolean }>('/passkeys') })
  const [editing, setEditing] = useState<'name' | 'icloud'>()
  const [addingPasskey, setAddingPasskey] = useState(false)
  if (!me.data) return null
  const { user, channels } = me.data
  const wa = channels.find((c) => c.channel === 'whatsapp')
  const icloud = channels.find((c) => c.channel === 'imessage' && c.address.includes('@'))?.address
  const stopEditing = () => setEditing(undefined)
  const addPasskey = async () => {
    setAddingPasskey(true)
    await addPasskeyNow(qc)
    setAddingPasskey(false)
  }
  return (
    <SettingsPage title="Account">
      <Card className="divide-y divide-line/70">
        <Row icon={<User />} title="Name" detail={editing === 'name' ? undefined : user.name} stack={editing === 'name'}>
          {editing === 'name' ? (
            <Edit label="Name" initial={user.name ?? ''} autoComplete="name" required maxLength={80} onCancel={stopEditing} onSave={async (name) => ((await change({ name: name.trim() }, 'Name saved')) ? (stopEditing(), true) : false)} />
          ) : (
            <Button size="sm" variant="outline" aria-label="Change name" onClick={() => setEditing('name')}>Change</Button>
          )}
        </Row>
        <Row icon={<Smartphone />} title="Phone" detail={formatPhone(user.phone)} />
        <Row icon={<BrandIcon id="whatsapp" />} title="WhatsApp" detail={wa ? formatPhone(wa.address) : 'Not connected. Chat with Impulse on WhatsApp too.'}>
          <Button size="sm" variant="outline" asChild>
            <Link to="/connect/whatsapp" aria-label={wa ? 'Change WhatsApp number' : 'Connect WhatsApp'}>{wa ? 'Change' : 'Connect'}</Link>
          </Button>
        </Row>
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
            <Button size="sm" variant="outline" aria-busy={addingPasskey} aria-label={pk.data.passkeys.length ? 'Add another passkey' : 'Set up a passkey'} onClick={() => void addPasskey()}>
              {addingPasskey ? 'Waiting…' : pk.data.passkeys.length ? 'Add another' : 'Set up'}
            </Button>
          ) : null}
        </Row>
      </Card>
    </SettingsPage>
  )
}

/** Notifications: Chat's, on this device. */
export function NotificationsPage() {
  return (
    <SettingsPage title="Notifications">
      <Card>{notificationsOffered() ? <NotificationsRow /> : <Empty>Not available here. On a phone, add Impulse to your Home Screen to get them.</Empty>}</Card>
    </SettingsPage>
  )
}

/** Reminders and routines: everything Impulse will do on its own. */
export function RemindersPage() {
  return (
    <SettingsPage title="Reminders and routines" description="Everything Impulse has scheduled for you, soonest first.">
      <Reminders />
    </SettingsPage>
  )
}

/** What Impulse knows: its notes about them and the rules it follows, and what it imported. */
export function MemoryPage() {
  return (
    <SettingsPage title="What Impulse knows" description="What Impulse remembers about you and the rules it follows. Delete anything you'd rather it forgot.">
      <Knows />
    </SettingsPage>
  )
}

// A page for the voice of Impulse's voice notes (feat/voice-per-person) goes here, as VoicePage, with its row on
// Settings after "What Impulse knows".

/** Payments: whether Impulse may pay without asking, and up to how much. */
export function PaymentsPage() {
  const me = useMe()
  const change = useChange()
  const [editing, setEditing] = useState(false)
  if (!me.data) return null
  const { user } = me.data
  const cur = user.country === 'IN' ? '₹' : '$'
  return (
    <SettingsPage title="Payments">
      <Section title="Spend without asking" description="Impulse always shows you the total and waits for your yes. Optionally, let it pay from balances you top up yourself (like your Blinkit wallet or Swiggy Money) without asking, up to a limit per purchase. Cards always ask.">
        <Row title={user.autopayLimit ? `Up to ${cur}${user.autopayLimit.toLocaleString()} per purchase` : 'Off, always ask'} detail="You'll still get a message each time it pays." stack={editing}>
          {editing ? (
            <Edit
              label={`Limit per purchase, in ${cur === '₹' ? 'rupees' : 'dollars'}. 0 turns it off.`}
              initial={String(user.autopayLimit || '')}
              inputMode="numeric"
              pattern="[0-9]*"
              placeholder="0 = off"
              before={<span className="text-sm text-ink-soft" aria-hidden>{cur}</span>}
              onCancel={() => setEditing(false)}
              onSave={async (v) => ((await change({ autopayLimit: Number(v.replace(/\D/g, '') || 0) }, 'Limit saved')) ? (setEditing(false), true) : false)}
            />
          ) : (
            <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{user.autopayLimit ? 'Change limit' : 'Set a limit'}</Button>
          )}
        </Row>
      </Section>
    </SettingsPage>
  )
}

/** Usage: how much of today's allowance is used, and what happens past it. */
export function UsagePage() {
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<{ percent: number; over: boolean; slowSeconds?: number }>('/usage') })
  return (
    <SettingsPage title="Usage" description="Resets at your midnight. Past it, replies slow down but never stop.">
      <Card>
        <div className="space-y-2 p-4">
          <div className="flex justify-between text-sm"><span>Today</span><span className="text-ink-soft">{usage.data ? `${usage.data.percent}% used` : usage.isError ? 'Not available' : '…'}</span></div>
          <Progress value={usage.data?.percent ?? 0} label="Today's allowance used" />
          {usage.data && usageNote(usage.data) ? <p className="text-sm text-ink-soft">{usageNote(usage.data)}</p> : null}
        </div>
      </Card>
    </SettingsPage>
  )
}

/** Appearance: light or dark for the app on this device, the phone's setting (the default), or always one. */
export function AppearancePage() {
  const { choice, theme } = useTheme()
  const options: Array<{ value: ThemeChoice; label: string; icon: ReactNode }> = [
    { value: 'system', label: 'System', icon: <Smartphone aria-hidden /> },
    { value: 'light', label: 'Light', icon: <Sun aria-hidden /> },
    { value: 'dark', label: 'Dark', icon: <Moon aria-hidden /> },
  ]
  return (
    <SettingsPage title="Appearance">
      <Card>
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
      </Card>
    </SettingsPage>
  )
}

/** Data and privacy: all of it in one file, whether conversations help improve Impulse, and Google's deletion. */
export function PrivacyPage() {
  const me = useMe()
  const change = useChange()
  if (!me.data) return null
  return (
    <SettingsPage title="Data and privacy">
      <Card className="divide-y divide-line/70">
        <DownloadRow />
        <Row title="Help improve Impulse" detail="Allow your conversations to be used to improve Impulse. Turning this off applies from now on.">
          <Switch checked={me.data.user.trainingOptIn} onCheckedChange={(v) => void change({ trainingOptIn: v })} aria-label="Help improve Impulse" />
        </Row>
        <Row title="Google data deletion" detail="No deletion requested." />
      </Card>
    </SettingsPage>
  )
}

/** Account management: deleting the account, behind typing DELETE. */
export function AccountManagementPage() {
  const qc = useQueryClient()
  const [confirm, setConfirm] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  return (
    <SettingsPage title="Account management">
      <Card>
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
      </Card>
    </SettingsPage>
  )
}
