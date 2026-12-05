// Settings (R14.3 to R14.5). Settings itself holds what people come for most, how to reach Impulse and the
// connectors, and under them a short list of rows, each opening a page of its own, as Instinct's settings do
// (owner, 2026-12-05: "keep it clean, use sub-menus"). Those pages are in settings-pages.tsx and are exported from
// here, so they arrive in the same file of code as Settings and a row opens its page at once.
import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, BellRing, Brain, Calendar, CalendarClock, ChevronDown, Contact, Ellipsis, ExternalLink, FileText, Gauge, HardDrive, Mail, MessageCircle, Moon, Phone, Presentation, ShieldCheck, SquareCheck, Sun, Table, User, UserCog, Wallet } from 'lucide-react'
import { api } from '@/lib/api'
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
import { notificationsOffered } from '@/components/chat/push-card'
import { pushState } from '@/lib/push'
import { useTheme } from '@/lib/theme'
import { connectError } from '@/lib/connect-error'

export { AccountManagementPage, AccountPage, AppearancePage, MemoryPage, NotificationsPage, PaymentsPage, PrivacyPage, RemindersPage, UsagePage } from './settings-pages'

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

/** "Open" on a computer; on a phone a compact arrow, so the number or address beside it has room. */
function Opens({ label = 'Open' }: { label?: string }) {
  return (
    <>
      <span className="max-sm:hidden">{label}</span>
      <ArrowUpRight className="sm:hidden" aria-hidden />
    </>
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
  const usage = useQuery({ queryKey: ['usage'], queryFn: () => api<{ percent: number }>('/usage') })
  const { choice, theme } = useTheme()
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
  const cur = user.country === 'IN' ? '₹' : '$'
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
          <Row icon={<Mail />} title="Email" detail={<>{user.agentEmail.split('@')[0]}@<wbr />{user.agentEmail.split('@')[1]}</>}>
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

      {/* The rest, a page each. Plain rows straight in their cards, so the first and last take its corners. */}
      <nav aria-label="More settings" className="space-y-4">
        <Card className="divide-y divide-line/70">
          <LinkRow to="/settings/account" {...opens} icon={<User />} title="Account" detail={user.name} />
          {notificationsOffered() ? <LinkRow to="/settings/notifications" {...opens} icon={<BellRing />} title="Notifications" detail={pushState() === 'granted' ? 'On' : 'Off'} /> : null}
          <LinkRow to="/settings/reminders" {...opens} icon={<CalendarClock />} title="Reminders and routines" detail={scheduled.data ? (scheduled.data.schedules.length ? count(scheduled.data.schedules.length, 'thing scheduled', 'things scheduled') : 'Nothing scheduled') : undefined} />
          <LinkRow to="/settings/memory" {...opens} icon={<Brain />} title="What Impulse knows" detail={known.data ? (known.data.notes.length ? count(known.data.notes.length, 'thing remembered', 'things remembered') : 'Nothing yet') : undefined} />
          {/* The voice of Impulse's voice notes goes here (feat/voice-per-person): /settings/voice, VoicePage. */}
          <LinkRow to="/settings/payments" {...opens} icon={<Wallet />} title="Payments" detail={user.autopayLimit ? `Up to ${cur}${user.autopayLimit.toLocaleString()} per purchase without asking` : 'Off, always ask'} />
          <LinkRow to="/settings/usage" {...opens} icon={<Gauge />} title="Usage" detail={usage.data ? `${usage.data.percent}% used today` : undefined} />
          <LinkRow to="/settings/appearance" {...opens} icon={theme === 'dark' ? <Moon /> : <Sun />} title="Appearance" detail={choice === 'system' ? 'System' : choice === 'dark' ? 'Dark' : 'Light'} />
        </Card>
        <Card className="divide-y divide-line/70">
          <LinkRow to="/settings/privacy" {...opens} icon={<ShieldCheck />} title="Data and privacy" />
          <LinkRow to="/settings/account-management" {...opens} icon={<UserCog />} title="Account management" />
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
