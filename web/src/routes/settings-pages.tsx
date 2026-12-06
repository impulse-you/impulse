// Settings' own pages, each opened from its row on Settings (routes/settings.tsx). Settings keeps what people use
// often (how to reach Impulse, their account, the connectors) and a few rows open the rest, in the same cards and
// rows Settings has always used (owner, 2026-12-05: "it's just cluttered, unclutter it smartly"). Each page has an
// address of its own, so Back (a phone's, an iPhone's edge swipe, the browser's, or the arrow at the top of the
// page) goes back to Settings where it was left.
//
// A new page is a component here, a line in main.tsx's list of Settings' pages, and a row on Settings.
import { useState, type InputHTMLAttributes, type ReactNode } from 'react'
import { Link, useRouter, useRouterState } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronLeft, Download, Moon, Smartphone, Sun } from 'lucide-react'
import { api, type Me } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, Empty, LinkRow, Row, Section } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog'
import { ErrorText, Progress, Switch } from '@/components/ui/misc'
import { attempt, reason } from '@/components/ui/toast'
import { useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { habits } from '@/lib/habits'
import { NotificationsRow, notificationsOffered } from '@/components/chat/push-card'
import { Knows, Reminders } from '@/components/your-data'
import { DataExport } from '@/components/data-export'
import { usageNote } from '@/lib/your-data'
import { setThemeChoice, useTheme, type ThemeChoice } from '@/lib/theme'
import { VoiceSection } from '@/components/voice-picker'
import { shownMoney } from '@/lib/money'

/**
 * The way back to Settings. Opened from its row, Settings is the step beneath, so the arrow is Back itself and
 * Settings comes back where it was. Opened any other way (a link in a message, a reload of a page reached some
 * other way), it goes to Settings in this page's place, so a Back from there does not return here.
 */
function BackToSettings({ to = '/settings' }: { to?: '/settings' | '/settings/privacy' }) {
  const router = useRouter()
  const fromRow = useRouterState({ select: (s) => !!s.location.state.fromSettings })
  // The phone's own arrow: a chevron on an iPhone, an arrow on Android and a computer.
  const Icon = habits() === 'ios' ? ChevronLeft : ArrowLeft
  return (
    <Link
      to={to}
      replace
      aria-label={to === '/settings' ? 'Back to Settings' : 'Back'}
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
function SettingsPage({ title, description, children, back }: { title: string; description?: string; children: ReactNode; back?: '/settings/privacy' }) {
  useTitle(title)
  return (
    <div className="space-y-6">
      <div>
        {/* The arrow's own padding sits outside the page's edge, so its icon lines up with the cards below. */}
        <div className="-ml-2.5 flex items-center gap-1">
          <BackToSettings {...(back ? { to: back } : {})} />
          <h1 className="font-serif text-2xl sm:text-3xl">{title}</h1>
        </div>
        {description ? <p className="mt-1.5 text-sm leading-relaxed text-ink-soft">{description}</p> : null}
      </div>
      <div className="space-y-10">{children}</div>
    </div>
  )
}

/** Changes something on the account. The page shows the new value at once and puts the old one back if it fails. */
export function useChange() {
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
export function Edit({ label, initial, onSave, onCancel, before, ...field }: { label: string; initial: string; onSave: (value: string) => Promise<boolean>; onCancel: () => void; before?: ReactNode } & Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'>) {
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
    <SettingsPage title="What Impulse knows" description="What Impulse remembers about you and the rules it follows. Delete anything you'd like Impulse to forget.">
      <Knows />
    </SettingsPage>
  )
}

/**
 * General: the small settings, each a few words and a control, together on one page rather than a row each on
 * Settings. Whether Impulse may pay without asking, how the app looks, its notifications, and today's usage. Not
 * "Preferences", which is a group of notes in What Impulse knows.
 */
export function GeneralPage() {
  const me = useMe()
  const change = useChange()
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<{ percent: number; over: boolean; slowSeconds?: number }>('/usage') })
  const { choice, theme } = useTheme()
  const [editing, setEditing] = useState(false)
  if (!me.data) return null
  const { user } = me.data
  const cur = user.currency
  const themes: Array<{ value: ThemeChoice; label: string; icon: ReactNode }> = [
    { value: 'system', label: 'System', icon: <Smartphone aria-hidden /> },
    { value: 'light', label: 'Light', icon: <Sun aria-hidden /> },
    { value: 'dark', label: 'Dark', icon: <Moon aria-hidden /> },
  ]
  return (
    <SettingsPage title="General">
      <Section title="Spend without asking" description="Impulse always shows you the total and waits for your yes. If you like, it can pay without asking from balances you top up yourself, such as a store's own wallet or a gift card balance, up to a limit per purchase. Cards always ask.">
        {cur ? (
          <Row title={user.autopayLimit ? `Up to ${shownMoney(user.autopayLimit, cur)} per purchase` : 'Always asks first'} detail="You'll still get a message each time it pays." stack={editing}>
            {editing ? (
              <Edit
                label={`Limit per purchase, in ${cur.name}. 0 turns it off.`}
                initial={String(user.autopayLimit || '')}
                inputMode="numeric"
                pattern="[0-9]*"
                placeholder="0 = off"
                before={<span className="text-sm text-ink-soft" aria-hidden>{cur.symbol}</span>}
                onCancel={() => setEditing(false)}
                onSave={async (v) => ((await change({ autopayLimit: Number(v.replace(/\D/g, '') || 0) }, 'Limit saved')) ? (setEditing(false), true) : false)}
              />
            ) : (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{user.autopayLimit ? 'Change limit' : 'Set a limit'}</Button>
            )}
          </Row>
        ) : (
          <Row title="Always asks first" detail="Spending without asking is not offered in your currency yet." />
        )}
      </Section>

      {/* The voice and accent of Impulse's voice notes, with a sample of each voice (components/voice-picker.tsx). */}
      <VoiceSection />

      <Section title="Appearance">
        <Row icon={theme === 'dark' ? <Moon /> : <Sun />} title="Theme" detail={choice === 'system' ? `Follows your phone, which is ${theme} now.` : `Always ${choice}, on this device.`} stack>
          <div role="radiogroup" aria-label="Theme" className="flex rounded-full border border-line bg-mist p-0.5 text-sm">
            {themes.map((o) => (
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

      <Section title="Notifications">
        {notificationsOffered() ? <NotificationsRow /> : <Empty>Notifications come with the Impulse app on your Home Screen.</Empty>}
      </Section>

      <Section title="Usage" description="Your allowance resets at midnight where you are. After that, replies slow down but never stop.">
        <div className="space-y-2 p-4">
          <div className="flex justify-between text-sm"><span>Today</span><span className="text-ink-soft">{usage.data ? `${usage.data.percent}% used` : usage.isError ? 'Not available' : '…'}</span></div>
          <Progress value={usage.data?.percent ?? 0} label="Today's allowance used" />
          {usage.data && usageNote(usage.data) ? <p className="text-sm text-ink-soft">{usageNote(usage.data)}</p> : null}
        </div>
      </Section>
    </SettingsPage>
  )
}

/** Data and privacy: all of it in one file, whether what went wrong helps improve Impulse, and Google's deletion. */
export function PrivacyPage() {
  const me = useMe()
  const change = useChange()
  if (!me.data) return null
  return (
    <SettingsPage title="Data and privacy">
      <Card className="divide-y divide-line/70">
        <LinkRow to="/settings/export" state={{ fromSettings: true }} icon={<Download />} title="Download my data" detail="A zip of everything Impulse keeps for you" />
        <Row title="Help improve Impulse" detail="Impulse learns from tasks that went wrong to get better for everyone. Names, numbers and anything personal are removed first, and what is kept is deleted after 90 days. Turning this off applies from now on.">
          <Switch checked={me.data.user.trainingOptIn} onCheckedChange={(v) => void change({ trainingOptIn: v })} aria-label="Help improve Impulse" />
        </Row>
        <Row title="Google data deletion" detail="You haven't asked for your Google data to be deleted." />
      </Card>
    </SettingsPage>
  )
}

/** Download my data: the export, opened from Data and privacy, so its Back goes there. */
export function ExportPage() {
  return (
    <SettingsPage title="Download my data" description="Everything Impulse keeps for you, in one file you can open on any computer. Once it is ready, you can download it for 7 days." back="/settings/privacy">
      <DataExport />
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
