// Settings (R14.3 to R14.5). It keeps what people use often, in the cards it has always had: how to reach Impulse,
// their account and the connectors. Everything else is a few rows below, each saying in a line what is inside and
// opening a page of its own (owner, 2026-12-05: "it's just cluttered, unclutter it smartly"). Those pages are in
// settings-pages.tsx and are exported from here, so they arrive in the same file of code as Settings and a row
// opens its page at once.
import { useEffect, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, AtSign, Brain, Calendar, CalendarClock, ChevronDown, Contact, Ellipsis, ExternalLink, FileText, HardDrive, KeyRound, Mail, MessageCircle, Phone, Presentation, ShieldCheck, SlidersHorizontal, Smartphone, SquareCheck, Table, User, UserCog, Zap } from 'lucide-react'
import { api, type Me } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, LinkRow, Row, Section, Tag } from '@/components/ui/card'
import { CopyButton } from '@/components/ui/copy'
import { BrandIcon, hasBrand } from '@/components/brand'
import { formatPhone } from '@/lib/phone'
import { Confirm } from '@/components/ui/dialog'
import { LoadError, MenuContent, MenuItem, MenuRoot, MenuTrigger } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'
import { RowsSkeleton, useMe } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { SayHi } from '@/components/say-hi'
import { AddToHomeScreen } from '@/components/install'
import { addPasskey as addPasskeyNow } from '@/components/passkey-offer'
import { habits } from '@/lib/habits'
import { useTheme } from '@/lib/theme'
import { connectError } from '@/lib/connect-error'
import { Edit, useChange } from './settings-pages'
import { shownMoney } from '@/lib/money'
import { atBreak } from '@/lib/address'


/** An account name or address, wrapping after its @ when it has one (lib/address.ts). */
function Address({ value }: { value: string }) {
  const parts = atBreak(value)
  return parts ? <>{parts[0]}<wbr />{parts[1]}</> : <>{value}</>
}

export { AccountManagementPage, ExportPage, GeneralPage, MemoryPage, PrivacyPage, RemindersPage } from './settings-pages'

interface Connector {
  id: string
  name: string
  description: string
  accounts?: string[]
  /** For each account, the parts of it the person allowed Impulse to use (Google: mail, calendar and so on). */
  access?: Record<string, string[]>
  /** Accounts that no longer let Impulse in (access removed, password changed), to be connected again. */
  broken?: string[]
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

/** "Open" on a computer; on a phone a compact arrow, so the number or address beside it has room. */
function Opens({ label = 'Open' }: { label?: string }) {
  return (
    <>
      <span className="max-sm:hidden">{label}</span>
      <ArrowUpRight className="sm:hidden" aria-hidden />
    </>
  )
}

/**
 * Account: who they are to Impulse, the apps they reach it from, and how they sign in. A line of detail each, as
 * short as it can be while still reading as a sentence; Name and the iCloud email change in place.
 */
function AccountSection({ me }: { me: Me }) {
  const qc = useQueryClient()
  const change = useChange()
  const pk = useQuery({ queryKey: ['passkeys'], queryFn: () => api<{ passkeys: Array<{ id: string }>; canAdd: boolean }>('/passkeys') })
  const [editing, setEditing] = useState<'name' | 'icloud'>()
  const [addingPasskey, setAddingPasskey] = useState(false)
  const { user, channels } = me
  const wa = channels.find((c) => c.channel === 'whatsapp')
  const icloud = channels.find((c) => c.channel === 'imessage' && c.address.includes('@'))?.address
  const keys = pk.data?.passkeys.length ?? 0
  const stopEditing = () => setEditing(undefined)
  const addPasskey = async () => {
    setAddingPasskey(true)
    await addPasskeyNow(qc)
    setAddingPasskey(false)
  }
  return (
    <Section title="Account">
      <Row icon={<User />} title="Name" detail={editing === 'name' ? undefined : user.name} stack={editing === 'name'}>
        {editing === 'name' ? (
          <Edit label="Name" initial={user.name ?? ''} autoComplete="name" required maxLength={80} onCancel={stopEditing} onSave={async (name) => ((await change({ name: name.trim() }, 'Name saved')) ? (stopEditing(), true) : false)} />
        ) : (
          <Button size="sm" variant="outline" aria-label="Change name" onClick={() => setEditing('name')}>Change</Button>
        )}
      </Row>
      <Row icon={<Smartphone />} title="Phone" detail={fmt(user.phone)} />
      <Row icon={<BrandIcon id="whatsapp" />} title="WhatsApp" detail={wa ? fmt(wa.address) : 'Chat with Impulse on WhatsApp too.'}>
        <Button size="sm" variant="outline" asChild>
          <Link to="/connect/whatsapp" aria-label={wa ? 'Change WhatsApp number' : 'Connect WhatsApp'}>{wa ? 'Change' : 'Connect'}</Link>
        </Button>
      </Row>
      <Row icon={<AtSign />} title="iCloud email for iMessage" detail={editing === 'icloud' ? undefined : (icloud ?? 'Not added yet')} stack={editing === 'icloud'}>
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
      <Row
        icon={<KeyRound />}
        title="Secure sign-in"
        detail={keys ? (keys === 1 ? 'A passkey is set up.' : `${keys} passkeys are set up.`) : pk.data?.canAdd ? 'Sign in with a passkey instead of a code.' : 'Can be set up after 3 days on this device.'}
      >
        {pk.data?.canAdd ? (
          <Button size="sm" variant="outline" aria-busy={addingPasskey} aria-label={keys ? 'Add another passkey' : 'Set up a passkey'} onClick={() => void addPasskey()}>
            {addingPasskey ? 'Waiting…' : keys ? 'Add another' : 'Set up'}
          </Button>
        ) : null}
      </Row>
    </Section>
  )
}

/** How many of something, in words: "Nothing scheduled", "1 thing", "3 things". */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function Settings() {
  useTitle('Settings')
  const me = useMe()
  const qc = useQueryClient()
  const connectors = useQuery({ queryKey: ['connectors'], queryFn: () => api<{ connectors: Connector[] }>('/connectors') })
  // What the rows below say about the pages they open. The server sends all of it with the page (src/web/boot.ts).
  const scheduled = useQuery({ queryKey: ['schedules'], queryFn: () => api<{ schedules: unknown[] }>('/schedules') })
  const known = useQuery({ queryKey: ['memories'], queryFn: () => api<{ notes: unknown[]; observed: number }>('/memories') })
  const { choice } = useTheme()
  const [disconnecting, setDisconnecting] = useState<Connector>()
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
  // Each row marks the step it adds, so its page's arrow knows Settings is beneath (settings-pages.tsx).
  const opens = { state: { fromSettings: true } }

  return (
    <div className="space-y-10 max-sm:[&>h1+*]:!mt-0">
      {/* On a phone the tab bar already names the page: the title is there for screen readers. */}
      <h1 className="font-serif text-3xl max-sm:sr-only">Settings</h1>
      {connectNotice ? <p role="alert" className="rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-ink-soft">{connectNotice}</p> : null}
      {user.chatted ? null : <SayHi />}
      {/* First thing until Impulse has been installed on a phone once; then last, still there for another phone. */}
      {user.appInstalled ? null : <AddToHomeScreen />}

      <Section title="Contact">
        {/* Each shown only when Impulse has that way in for them (see numbersFor on the server). */}
        {numbers.imessage ? (
          <Row icon={<MessageCircle />} title="Messages" detail={fmt(numbers.imessage)}>
            <CopyButton value={numbers.imessage} what="Messages number" />
            <Button size="sm" variant="outline" asChild><a href={`sms:${numbers.imessage}`} aria-label="Open Messages"><Opens /></a></Button>
          </Row>
        ) : null}
        {wa && numbers.whatsapp ? (
          <Row icon={<BrandIcon id="whatsapp" />} title="WhatsApp" detail={fmt(numbers.whatsapp)}>
            <CopyButton value={numbers.whatsapp} what="WhatsApp number" />
            <Button size="sm" variant="outline" asChild><a href={`https://wa.me/${numbers.whatsapp.replace(/\D/g, '')}`} aria-label="Open WhatsApp"><Opens /></a></Button>
          </Row>
        ) : null}
        {user.agentEmail ? (
          <Row icon={<Mail />} title="Email" detail={<Address value={user.agentEmail} />}>
            <CopyButton value={user.agentEmail} what="email address" />
            <Button size="sm" variant="outline" asChild><a href={`mailto:${user.agentEmail}`} aria-label="Open Email"><Opens /></a></Button>
          </Row>
        ) : null}
        {numbers.call ? (
          <Row icon={<Phone />} title="Phone call" detail={fmt(numbers.call)}>
            <CopyButton value={numbers.call} what="phone number" />
            {/* As wide as the Open buttons above, so its copy button lines up with theirs. */}
            <Button size="sm" variant="outline" className="sm:min-w-[70px]" asChild><a href={`tel:${numbers.call}`} aria-label="Call Impulse"><Opens label="Call" /></a></Button>
          </Row>
        ) : null}
        {numbers.telegram ? (
          <Row icon={<BrandIcon id="telegram" />} title="Telegram" detail={`@${numbers.telegram}`}>
            <Button size="sm" variant="outline" asChild><a href={`https://t.me/${numbers.telegram}`} aria-label="Open Telegram"><Opens /></a></Button>
          </Row>
        ) : null}
        {/* An iPhone's button: no use on an Android phone, so not offered there. */}
        {habits() === 'android' ? null : (
          <Row icon={<Zap />} title="Action Button" detail="Press it and speak to Impulse.">
            <Button size="sm" variant="outline" asChild>
              <Link to="/shortcut" aria-label="Set up the Action Button">Set up</Link>
            </Button>
          </Row>
        )}
      </Section>

      <AccountSection me={me.data} />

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
                    {(c.accounts?.length ? c.accounts : ['']).map((a, n) => {
                      const broken = c.broken?.includes(a) ?? false
                      return (
                      <li key={a || n} className="flex min-h-11 items-center justify-between gap-3 border-t border-line/70 first:border-t-0">
                        <div className="min-w-0 flex-1 py-2">
                          <span className="break-words text-sm">{a ? <Address value={a} /> : broken ? null : <span className="font-medium text-good">Connected</span>}{n === 0 && (c.accounts?.length ?? 0) > 1 ? <Tag>Main</Tag> : null}</span>
                          {broken ? (
                            // Under the address, so a phone keeps the whole address on one line beside the menu.
                            <>
                              <p className="text-sm text-bad">Impulse can no longer reach this account. Connect it again to keep using it.</p>
                              <Button size="sm" variant="outline" className="mt-2" asChild>
                                <a href={`/api/connect/${c.id}`} aria-label={`Reconnect ${a || c.name}`}>Reconnect</a>
                              </Button>
                            </>
                          ) : <Access services={c.access?.[a] ?? []} />}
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
                      )
                    })}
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

      {/* The rest, a page each, in the same cards and rows. Straight in their cards, so the first and last take its corners. */}
      <nav aria-label="More settings" className="space-y-4">
        <Card className="divide-y divide-line/70">
          <LinkRow to="/settings/reminders" {...opens} icon={<CalendarClock />} title="Reminders and routines" detail={scheduled.data ? (scheduled.data.schedules.length ? count(scheduled.data.schedules.length, 'thing scheduled', 'things scheduled') : 'Nothing scheduled yet') : undefined} />
          <LinkRow to="/settings/memory" {...opens} icon={<Brain />} title="What Impulse knows" detail={known.data ? (known.data.notes.length ? count(known.data.notes.length, 'thing remembered', 'things remembered') : 'Nothing remembered yet') : undefined} />
          <LinkRow to="/settings/general" {...opens} icon={<SlidersHorizontal />} title="General" detail={user.autopayLimit && user.currency ? `Pays up to ${shownMoney(user.autopayLimit, user.currency)} without asking` : `Asks before paying, ${choice} theme`} />
        </Card>
        <Card className="divide-y divide-line/70">
          <LinkRow to="/settings/privacy" {...opens} icon={<ShieldCheck />} title="Data and privacy" detail={user.trainingOptIn ? 'Helping improve Impulse' : 'Not helping improve Impulse'} />
          <LinkRow to="/settings/account-management" {...opens} icon={<UserCog />} title="Account management" detail="Delete your account" />
        </Card>
      </nav>
      {user.appInstalled ? <AddToHomeScreen /> : null}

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
    </div>
  )
}
