// The smaller pieces around the conversation: what a press and hold on a message offers (a row of reactions,
// Reply, Copy, Save, Share, Info), the sheet that shows picked files before they are sent with a caption, a
// call's details with what was said, and "Media, links and docs".
import { GroupFace, ImpulseAvatar } from '@/components/chat/wa-icons'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { habits } from '@/lib/habits'
import { ArrowDownLeft, ArrowLeft, X as Close, BellOff, ChevronLeft, ChevronRight, Smartphone, Copy, Download, FileText, Image as ImageIcon, Info, KeyRound, Link2, LogOut, Phone, Plus, Reply, Search, SendHorizontal, Settings, Share2, Star, Users, X } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Sheet } from '@/components/chat/sheet'
import { exitWords } from '@/components/chat/row'
import { Link } from '@tanstack/react-router'
import { toast } from '@/components/ui/toast'
import { CHANNEL_NAME, callLabel, dayLabel, fileType, href, isImage, isVideo, linkify, size, timeLabel, type ChatFile, type ChatItem } from '@/lib/chat'
import { Ticks } from '@/components/chat/bubble'
import { cn } from '@/lib/utils'

/**
 * Whether panels dock beside the conversation: inside a chat on a computer, as WhatsApp Web's contact info and
 * search open on the right while the conversation narrows (the chat screen gives the room). Elsewhere a panel
 * takes the whole screen, as on a phone.
 */
export const DockPanels = createContext(false)

export function Panel({ title, onClose, children, headClass, className }: { title: string; onClose: () => void; children: React.ReactNode; /** The header's own look, where a panel draws it on the wallpaper (message info on a phone). */ headClass?: string; className?: string }) {
  const dock = useContext(DockPanels) && habits() === 'web'
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div
      role={dock ? 'complementary' : 'dialog'}
      aria-modal={dock ? undefined : true}
      aria-label={title}
      className={cn(
        'flex flex-col bg-[var(--chat-sheet)]',
        className,
        dock ? 'absolute inset-y-0 right-0 z-30 w-full border-l border-[var(--chat-line)] sm:w-[24rem]' : 'fixed inset-0 z-50 sm:inset-y-0 sm:left-auto sm:w-[26rem] sm:border-l sm:border-[var(--chat-line)] sm:elevation-floating',
      )}
    >
      {habits() === 'ios' && !dock ? (
        // An iPhone, as WhatsApp's (the owner's recording, 2026-12-05): the chat's round back button, the title centred.
        <div className={cn('relative flex items-center px-4 pb-2 pt-[max(8px,calc(env(safe-area-inset-top)-0.33px))] text-[var(--chat-head-ink)]', headClass)}>
          <button type="button" onClick={onClose} className="chat-glass flex size-[44.33px] shrink-0 items-center justify-center rounded-full" aria-label="Back">
            <ChevronLeft className="size-6" />
          </button>
          <h2 className="pointer-events-none absolute inset-x-0 text-center text-[17px] font-semibold">{title}</h2>
        </div>
      ) : (
      <div className={cn('flex items-center gap-3 border-b border-[var(--chat-line)] px-2 pb-2 pt-[max(0.5rem,var(--status-clear))] text-[var(--chat-head-ink)]', headClass)}>
        <button type="button" onClick={onClose} className="chat-hover-ring flex size-10 items-center justify-center rounded-full" aria-label={dock ? 'Close' : 'Back'}>
          {dock ? <Close className="size-5" /> : <ArrowLeft className="size-6" strokeWidth={1.75} />}
        </button>
        {/* WhatsApp's own title text in the conversation's panels (the owner's recordings): 22 on Android, 16 on a computer. */}
        <h2 className={habits() === 'web' ? 'text-body/[inherit]' : habits() === 'ios' ? 'text-[17px] font-semibold' : 'text-heading/[inherit]'}>{title}</h2>
      </div>
      )}
      <div className="flex-1 overflow-y-auto">{children}</div>
    </div>
  )
}

export function CallDetails({ item, onClose, onCall }: { item: ChatItem; onClose: () => void; onCall?: () => void }) {
  const c = item.call!
  const l = callLabel(c)
  return (
    <Panel title="Call info" onClose={onClose}>
      <div className="m-3 rounded-card bg-[var(--chat-surface)] p-4">
        <div className="text-small text-[var(--chat-meta)]">{dayLabel(item.at)}</div>
        <div className="mt-2 flex items-center justify-between">
          <div>
            <div className={cn('text-body/[inherit]', l.missed ? 'text-bad' : '')}>{c.theyCalled ? 'Outgoing' : 'Incoming'} · {l.title}</div>
            <div className="text-small text-[var(--chat-meta)]">{timeLabel(item.at)} · {l.detail}</div>
          </div>
          {onCall ? (
            <button type="button" onClick={onCall} className="rounded-full bg-[var(--chat-mic)] px-4 py-2 text-small font-medium text-[var(--chat-mic-ink)]">
              Call
            </button>
          ) : null}
        </div>
      </div>
      {c.transcript ? (
        <div className="m-3 rounded-card bg-[var(--chat-surface)] p-4">
          <h3 className="mb-2 text-small font-medium text-[var(--chat-ink)]">What was said</h3>
          <p className="whitespace-pre-wrap text-small leading-relaxed">{c.transcript}</p>
        </div>
      ) : null}
    </Panel>
  )
}

/**
 * "Message info", as WhatsApp's (the owner's recordings of WhatsApp on Android and WhatsApp Web, 2026-12-05): the
 * message itself, drawn as in the chat, on the wallpaper; then Read and Delivered, each with its ticks and its time,
 * "-" where there is none. On a phone the header sits on the wallpaper too and the two rows are a white card on a
 * light page; on a computer the panel docks beside the chat and the rows sit on it. Read is when Impulse first spoke
 * after the message, which is when its ticks turn blue (routes/chat.tsx statusOf).
 */
export function MessageInfo({ item, read, readAt, bubble, onClose }: { item: ChatItem; read: boolean; readAt?: string; bubble: React.ReactNode; onClose: () => void }) {
  const web = habits() === 'web'
  const when = (at?: string) => (at ? `${dayLabel(at)}, ${timeLabel(at)}` : '-')
  // Which app it went through, which WhatsApp has no need to say (the owner, 2026-12-05).
  const via = item.channel === 'app' ? 'Impulse app' : (CHANNEL_NAME[item.channel] ?? item.channel)
  // One's own message: Read and Delivered, as WhatsApp's, and the app it was sent from. A message received has info too
  // in Impulse, which WhatsApp's has not (the owner, 2026-12-05): one row, "Received on WhatsApp" (as the chat's own
  // "On WhatsApp" labels say it) with when it came under it, not a row for each.
  const rows: Array<{ kind: 'read' | 'delivered' | 'received' | 'via'; label: string; at?: string }> =
    item.from === 'me'
      ? [{ kind: 'read', label: 'Read', at: read ? readAt : undefined }, { kind: 'delivered', label: 'Delivered', at: item.at }, { kind: 'via', label: 'Sent from' }]
      : [{ kind: 'received', label: `Received on ${item.channel === 'app' ? 'the Impulse app' : via}`, at: item.at }]
  const icon = (kind: (typeof rows)[number]['kind'], size: string, scale: string, tone: string) =>
    kind === 'read' || kind === 'delivered' ? (
      <span className={cn('inline-flex origin-left', scale)}><Ticks status={kind === 'read' ? 'read' : 'sent'} /></span>
    ) : kind === 'received' ? (
      <ArrowDownLeft className={cn(size, tone)} strokeWidth={1.75} />
    ) : (
      <Smartphone className={cn(size, tone)} strokeWidth={1.75} />
    )
  if (habits() === 'ios')
    // An iPhone, as WhatsApp's (the owner's recording, measured at 3x): the day and the message on the wallpaper, then a
    // rounded-[4px] card 16 from the sides, its rows 51 tall: the ticks and Read or Delivered, the time at the right (three
    // small rings where there is none); and the app it went through.
    return (
      <Panel title="Message info" onClose={onClose} headClass="bg-[var(--chat-info-page-ios)]" className="bg-[var(--chat-info-page-ios)]">
        <div className="chat-wallpaper bg-[var(--chat-wall)] px-1 pb-4 pt-3">
          <div className="mb-3 flex justify-center"><span className="rounded-full bg-[var(--chat-bg)] px-3 py-1 text-fine/[inherit] font-semibold uppercase tracking-[0.06em] text-[var(--chat-ink-soft)] ring-1 ring-[var(--chat-line)]">{dayLabel(item.at)}</span></div>
          {bubble}
        </div>
        <div className="mx-4 mt-4 overflow-hidden rounded-surface bg-[var(--chat-info-card-ios)]">
          {rows.map((r, n) => (
            <div key={r.label} className={cn('flex items-center pl-5 pr-5', r.kind === 'received' ? 'py-3' : 'h-[51px]')}>
              <span className="flex w-[30px] shrink-0 justify-start">{icon(r.kind, 'size-[18px]', 'scale-[1.4]', 'text-[var(--chat-meta)]')}</span>
              <span className={cn('flex h-full flex-1 items-center justify-between', n ? 'border-t-[0.5px] border-[var(--chat-info-line)]' : '')}>
                {r.kind === 'received' ? (
                  // One row of two lines: where it came, then when (the owner, 2026-12-05).
                  <span className="min-w-0">
                    <span className="block text-[17px] leading-snug text-[var(--chat-ink)]">{r.label}</span>
                    <span className="mt-0.5 block text-body/[inherit] text-[var(--chat-meta)]">{when(r.at)}</span>
                  </span>
                ) : (
                  <>
                <span className="text-[17px] text-[var(--chat-ink)]">{r.label}</span>
                {r.kind === 'via' ? (
                  <span className="text-body/[inherit] text-[var(--chat-meta)]">{via}</span>
                ) : r.at ? (
                  <span className="text-body/[inherit] text-[var(--chat-ink)]"><span className="mr-1.5 text-[var(--chat-meta)]">{dayLabel(r.at).toLowerCase()}</span>{timeLabel(r.at)}</span>
                ) : (
                  <span className="flex gap-1" aria-label="Not yet"><span className="size-[7px] rounded-full border border-[var(--chat-meta)]" /><span className="size-[7px] rounded-full border border-[var(--chat-meta)]" /><span className="size-[7px] rounded-full border border-[var(--chat-meta)]" /></span>
                )}
                  </>
                )}
              </span>
            </div>
          ))}
        </div>
      </Panel>
    )
  return (
    <Panel title="Message info" onClose={onClose} headClass={web ? '' : 'border-b-0 bg-[var(--chat-wall)]'} className={web ? '' : 'bg-[var(--chat-info-page)]'}>
      <div className={cn('chat-wallpaper bg-[var(--chat-wall)] px-1', web ? 'pb-8 pt-6' : 'pb-3 pt-1')}>{bubble}</div>
      {web ? (
        <div className="pt-14">
          {rows.map((r) => (
            <div key={r.label} className="h-[72px] pl-12">
              <div className="flex items-center gap-2 text-body/[inherit] text-[var(--chat-ink)]">{icon(r.kind, 'size-4', '', 'text-[var(--chat-meta)]')}{r.label}</div>
              <div className="mt-0.5 text-small/[inherit] text-[var(--chat-meta)]">{r.kind === 'via' ? via : when(r.at)}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mx-3 mt-3 rounded-[4px] bg-[var(--chat-info-card)] px-3 elevation-flat">
          {rows.map((r, n) => (
            <div key={r.label} className={cn('py-3', n ? 'border-t border-[var(--chat-info-line)]' : '')}>
              <div className="flex items-center gap-2 text-body/[inherit] text-[var(--chat-ink)]">{icon(r.kind, 'size-[18px]', 'scale-[1.3]', 'text-[var(--chat-info-time)]')}<span className="ml-1">{r.label}</span></div>
              <div className="mt-1 text-body/[inherit] text-[var(--chat-info-time)]">{r.kind === 'via' ? via : when(r.at)}</div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}

/** Everything shared in the conversation, as WhatsApp's "Media, links and docs": three tabs. */
export function MediaPanel({ items, onClose, onOpen }: { items: ChatItem[]; onClose: () => void; onOpen: (f: ChatFile) => void }) {
  const [tab, setTab] = useState<'media' | 'docs' | 'links'>('media')
  const files = items.flatMap((i) => (i.files ?? []).map((f) => ({ f, at: i.at })))
  const media = files.filter((x) => isImage(x.f) || isVideo(x.f)).reverse()
  const docs = files.filter((x) => !isImage(x.f) && !isVideo(x.f)).reverse()
  const links = items.flatMap((i) => linkify(i.text).flatMap((p) => ('link' in p ? [{ link: p.link, at: i.at }] : []))).reverse()
  return (
    <Panel title="Media, links and docs" onClose={onClose}>
      <div className="sticky top-0 flex bg-[var(--chat-head)]" role="tablist">
        {(['media', 'docs', 'links'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('flex-1 border-b-[3px] py-3 text-small font-medium capitalize transition-colors hover:bg-[var(--chat-press)]', tab === t ? 'border-[var(--chat-ink)] text-[var(--chat-ink)]' : 'border-transparent text-[var(--chat-meta)] hover:text-[var(--chat-ink)]')}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'media' ? (
        media.length ? (
          <div className="grid grid-cols-3 gap-0.5 p-0.5 sm:grid-cols-4">
            {media.map(({ f }) => (
              <button key={f.url} type="button" onClick={() => onOpen(f)} className="aspect-square overflow-hidden bg-[var(--chat-press-strong)]" aria-label="Open">
                {isVideo(f) ? <video src={`${f.url}#t=0.1`} muted preload="metadata" className="size-full object-cover" /> : <img src={f.url} alt="" loading="lazy" className="size-full object-cover" />}
              </button>
            ))}
          </div>
        ) : (
          <p className="p-8 text-center text-small text-[var(--chat-meta)]">No photos or videos yet</p>
        )
      ) : tab === 'docs' ? (
        docs.length ? (
          <div className="divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
            {docs.map(({ f, at }) => (
              <a key={f.url} href={f.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 px-4 py-3">
                <span className="flex h-10 w-8 items-center justify-center rounded-[4px] border border-[var(--chat-line)] text-[9px] font-bold text-[var(--chat-ink-soft)]">{fileType(f)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body/[inherit]">{f.name ?? 'Document'}</span>
                  <span className="text-fine text-[var(--chat-meta)]">{dayLabel(at)}</span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <p className="p-8 text-center text-small text-[var(--chat-meta)]">No documents yet</p>
        )
      ) : links.length ? (
        <div className="divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
          {links.map(({ link, at }, n) => (
            <a key={n} href={href(link)} target="_blank" rel="noopener noreferrer" className="block px-4 py-3">
              <span className="block break-all text-small/[inherit] text-[var(--chat-link)]">{link}</span>
              <span className="text-fine text-[var(--chat-meta)]">{dayLabel(at)}</span>
            </a>
          ))}
        </div>
      ) : (
        <p className="p-8 text-center text-small text-[var(--chat-meta)]">No links yet</p>
      )}
    </Panel>
  )
}

/**
 * "Contact info" (or "Group info"), as WhatsApp opens on a tap of the name: the picture, call and search; media,
 * starred messages and mute; in a group the people in it, the invite link and Exit group; and the rest of the app.
 */
export function AboutPanel(p: { thread: string; title: string; picture?: string; subtitle: string; isGroup: boolean; invite?: string; members?: Array<{ id: string; name: string }>; onClose: () => void; onCall?: () => void; onSearch: () => void; onMedia: () => void; onStarred: () => void; onLeft: () => void }) {
  const qc = useQueryClient()
  const chats = useQuery({ queryKey: ['chats'], queryFn: () => api<{ chats: Array<{ id: string; muted: boolean }> }>('/chats') })
  const stored = !!chats.data?.chats.find((c) => c.id === p.thread)?.muted
  const [muted, setMuted] = useState<boolean>()
  const isMuted = muted ?? stored
  const [leaving, setLeaving] = useState(false)
  const mute = () => {
    const on = !isMuted
    setMuted(on)
    void api('/chat/state', { thread: p.thread, mute: on })
      .then(() => qc.invalidateQueries({ queryKey: ['chats'] }))
      .catch(() => (setMuted(!on), toast('That did not save. Try again.', 'bad')))
  }
  const leave = () =>
    void api('/chat/leave', { thread: p.thread })
      .then(() => (void qc.invalidateQueries({ queryKey: ['chats'] }), p.onLeft()))
      .catch(() => toast('That did not work. Try again.', 'bad'))
  const row = 'flex w-full items-center gap-4 px-4 py-3.5 text-left text-body/[inherit] active:bg-[var(--chat-press)]'
  return (
    <Panel title={p.isGroup ? 'Group info' : 'Contact info'} onClose={p.onClose}>
      <div className="flex flex-col items-center bg-[var(--chat-surface)] px-4 pb-5 pt-6">
        <span className={cn('size-24 overflow-hidden rounded-full', p.isGroup ? 'bg-ink' : '')}>
          {p.isGroup ? <GroupFace picture={p.picture} size="xl" /> : <ImpulseAvatar className="size-full" />}
        </span>
        <div className="mt-3 text-heading/[inherit] font-semibold">{p.title}</div>
        <div className="text-center text-small/[inherit] text-[var(--chat-meta)]">{p.isGroup ? `Group · ${(p.members?.length ?? 0) + 1} members` : p.subtitle}</div>
        <div className="mt-4 flex gap-3">
          {p.onCall ? (
            <button type="button" onClick={p.onCall} className="flex w-24 flex-col items-center gap-1 rounded-card bg-[var(--chat-sheet)] py-2.5 text-small/[inherit] text-[var(--chat-ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--chat-ink)_7%,var(--chat-sheet))]">
              <Phone className="size-5" aria-hidden /> Voice
            </button>
          ) : null}
          <button type="button" onClick={p.onSearch} className="flex w-24 flex-col items-center gap-1 rounded-card bg-[var(--chat-sheet)] py-2.5 text-small/[inherit] text-[var(--chat-ink)] transition-colors hover:bg-[color-mix(in_srgb,var(--chat-ink)_7%,var(--chat-sheet))]">
            <Search className="size-5" aria-hidden /> Search
          </button>
        </div>
      </div>
      <div className="mt-2 divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
        <button type="button" onClick={p.onMedia} className={row}>
          <ImageIcon className="size-5 text-[var(--chat-meta)]" aria-hidden /> <span className="flex-1">Media, links and docs</span> <ChevronRight className="size-4 text-[var(--chat-meta)]" aria-hidden />
        </button>
        <button type="button" onClick={p.onStarred} className={row}>
          <Star className="size-5 text-[var(--chat-meta)]" aria-hidden /> <span className="flex-1">Starred messages</span> <ChevronRight className="size-4 text-[var(--chat-meta)]" aria-hidden />
        </button>
        <button type="button" role="switch" aria-checked={isMuted} onClick={mute} className={row}>
          <BellOff className="size-5 text-[var(--chat-meta)]" aria-hidden /> <span className="flex-1">Mute notifications</span>
          <span className={cn('relative h-[26px] w-[46px] shrink-0 rounded-full transition-colors', isMuted ? 'bg-[var(--color-on)]' : 'bg-[var(--chat-switch-off)]')}>
            <span className={cn('absolute top-[3px] size-5 rounded-full bg-[var(--chat-surface)] elevation-flat transition-[left]', isMuted ? 'left-[23px]' : 'left-[3px]')} />
          </span>
        </button>
      </div>
      {p.isGroup ? (
        <div className="mt-2 bg-[var(--chat-surface)]">
          <div className="px-4 pb-1 pt-3 text-small/[inherit] text-[var(--chat-meta)]">{(p.members?.length ?? 0) + 1} members</div>
          <ul className="divide-y divide-[var(--chat-line)]">
            {[...(p.members ?? []).map((m) => ({ ...m, note: '' })), { id: 'impulse', name: 'Impulse', note: 'Assistant' }].map((m) => (
              <li key={m.id} className="flex items-center gap-3.5 px-4 py-2.5">
                <span className={cn('flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-body/[inherit] font-medium text-paper', m.id === 'impulse' ? '' : 'bg-ink')}>
                  {m.id === 'impulse' ? <ImpulseAvatar className="size-full" /> : m.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate text-body/[inherit]">{m.name}</span>
                {m.note ? <span className="text-small/[inherit] text-[var(--chat-meta)]">{m.note}</span> : null}
              </li>
            ))}
          </ul>
          {p.invite ? (
            <button type="button" onClick={() => void (typeof navigator.share === 'function' ? navigator.share({ title: p.title, url: p.invite! }).catch(() => {}) : navigator.clipboard?.writeText(p.invite!).then(() => toast('Invite link copied')))} className={cn(row, 'border-t border-[var(--chat-line)] text-[var(--chat-ink)]')}>
              <Link2 className="size-5" aria-hidden /> <span className="flex-1">Invite to group via link</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {p.isGroup ? (
        <div className="mt-2 bg-[var(--chat-surface)]">
          <button type="button" onClick={() => setLeaving(true)} className={cn(row, 'text-bad')}>
            <LogOut className="size-5" aria-hidden /> Exit group
          </button>
        </div>
      ) : null}
      <div className="mt-2 divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
        {[
          { to: '/connections', label: 'Connections', icon: Users },
          { to: '/vault', label: 'Vault', icon: KeyRound },
          { to: '/settings', label: 'Settings', icon: Settings },
        ].map((l) => (
          <Link key={l.to} to={l.to} className={row}>
            <l.icon className="size-5 text-[var(--chat-meta)]" aria-hidden /> <span className="flex-1">{l.label}</span> <ChevronRight className="size-4 text-[var(--chat-meta)]" aria-hidden />
          </Link>
        ))}
      </div>
      {leaving ? (
        <Sheet title={exitWords(p.title, p.members?.length === 1).title} onClose={() => setLeaving(false)}>
          <p className="px-6 pb-3 text-center text-small/[inherit] text-[var(--chat-meta)]">{exitWords(p.title, p.members?.length === 1).text}</p>
          <button type="button" onClick={leave} className="flex w-full items-center justify-center px-5 py-3.5 text-body/[inherit] font-medium text-bad active:bg-[var(--chat-press)]">
            {exitWords(p.title, p.members?.length === 1).button}
          </button>
          <button type="button" onClick={() => setLeaving(false)} className="flex w-full items-center justify-center border-t border-[var(--chat-line)] px-5 py-3.5 text-body/[inherit] active:bg-[var(--chat-press)]">
            Cancel
          </button>
        </Sheet>
      ) : null}
    </Panel>
  )
}
