// The smaller pieces around the conversation: what a press and hold on a message offers (a row of reactions,
// Reply, Copy, Save, Share, Info), the sheet that shows picked files before they are sent with a caption, a
// call's details with what was said, and "Media, links and docs".
import { GroupFace, ImpulseAvatar } from '@/components/chat/wa-icons'
import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { habits } from '@/lib/habits'
import { ArrowLeft, X as Close, BellOff, ChevronRight, Copy, Download, FileText, Image as ImageIcon, Info, KeyRound, Link2, LogOut, Phone, Plus, Reply, Search, SendHorizontal, Settings, Share2, Star, Users, X } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Sheet } from '@/components/chat/sheet'
import { Link } from '@tanstack/react-router'
import { toast } from '@/components/ui/toast'
import { callLabel, dayLabel, fileType, href, isImage, isVideo, linkify, size, timeLabel, type ChatFile, type ChatItem } from '@/lib/chat'
import { cn } from '@/lib/utils'

/** Files picked to send: a look at each and a caption, as WhatsApp asks before sending. */
export function SendFiles({ files, onSend, onClose }: { files: File[]; onSend: (caption: string, files: File[]) => void; onClose: () => void }) {
  const [list, setList] = useState(files)
  const [at, setAt] = useState(0)
  const [caption, setCaption] = useState('')
  const urls = useMemo(() => list.map((f) => URL.createObjectURL(f)), [list])
  useEffect(() => () => urls.forEach((u) => URL.revokeObjectURL(u)), [urls])
  const f = list[at]
  if (!f) return null
  const big = list.filter((x) => x.size > 25 * 1024 * 1024)
  return (
    <div role="dialog" aria-modal="true" aria-label="Send files" className="fixed inset-0 z-[60] flex flex-col bg-[#0b141a] text-white">
      <div className="flex items-center gap-2 px-2 pb-2 pt-[max(0.5rem,var(--status-clear))]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full hover:bg-[var(--chat-surface)]/10" aria-label="Cancel">
          <X className="size-6" />
        </button>
        <span className="truncate text-sm text-white/80">{f.name}</span>
      </div>
      <div className="flex flex-1 items-center justify-center overflow-hidden p-4">
        {/^image\//.test(f.type) ? (
          <img src={urls[at]} alt={f.name} className="max-h-full max-w-full object-contain" />
        ) : /^video\//.test(f.type) ? (
          <video src={urls[at]} controls playsInline className="max-h-full max-w-full" />
        ) : (
          <div className="flex flex-col items-center gap-3 text-center">
            <FileText className="size-20 text-white/70" aria-hidden />
            <div className="text-lg">{f.name}</div>
            <div className="text-sm text-white/60">
              {fileType({ mime: f.type, name: f.name })} · {size(f.size)}
            </div>
          </div>
        )}
      </div>
      {big.length ? <p role="alert" className="px-4 pb-2 text-center text-sm text-[#ff8a80]">Files over 25 MB can't be sent: {big.map((b) => b.name).join(', ')}</p> : null}
      {list.length > 1 ? (
        <div className="flex justify-center gap-2 overflow-x-auto px-3 pb-2">
          {list.map((x, n) => (
            <div key={n} className="relative shrink-0">
              <button type="button" onClick={() => setAt(n)} className={cn('size-14 overflow-hidden rounded-md bg-[var(--chat-surface)]/10', n === at ? 'ring-2 ring-[var(--chat-green)]' : '')} aria-label={`Show ${x.name}`}>
                {/^image\//.test(x.type) ? <img src={urls[n]} alt="" className="size-full object-cover" /> : <FileText className="m-auto size-6" aria-hidden />}
              </button>
              <button type="button" onClick={() => (setList((l) => l.filter((_, k) => k !== n)), setAt(0))} className="absolute -right-1 -top-1 flex size-5 items-center justify-center rounded-full bg-black text-white" aria-label={`Remove ${x.name}`}>
                <X className="size-3" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="flex items-end gap-2 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-1">
        <input value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Add a caption…" aria-label="Caption" className="h-12 min-w-0 flex-1 rounded-full bg-[#2a3942] px-4 text-[16px] text-white outline-none placeholder:text-white/50" onKeyDown={(e) => e.key === 'Enter' && !big.length && onSend(caption.trim(), list)} />
        <button type="button" disabled={!!big.length} onClick={() => onSend(caption.trim(), list)} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--chat-green)] text-white disabled:opacity-40" aria-label="Send">
          <SendHorizontal className="size-5" />
        </button>
      </div>
    </div>
  )
}

/** A full-screen panel with a back arrow: call details, message info, media and links. */
/**
 * Whether panels dock beside the conversation: inside a chat on a computer, as WhatsApp Web's contact info and
 * search open on the right while the conversation narrows (the chat screen gives the room). Elsewhere a panel
 * takes the whole screen, as on a phone.
 */
export const DockPanels = createContext(false)

export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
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
        dock ? 'absolute inset-y-0 right-0 z-30 w-full border-l border-[var(--chat-line)] sm:w-[24rem]' : 'fixed inset-0 z-50 sm:inset-y-0 sm:left-auto sm:w-[26rem] sm:border-l sm:border-[var(--chat-line)] sm:shadow-[var(--chat-shadow)]',
      )}
    >
      <div className="flex items-center gap-3 border-b border-[var(--chat-line)] px-2 pb-2 pt-[max(0.5rem,var(--status-clear))] text-[var(--chat-head-ink)]">
        <button type="button" onClick={onClose} className="chat-hover-ring flex size-10 items-center justify-center rounded-full" aria-label={dock ? 'Close' : 'Back'}>
          {dock ? <Close className="size-5" /> : <ArrowLeft className="size-6" strokeWidth={1.75} />}
        </button>
        <h2 className="font-serif text-[19px]">{title}</h2>
      </div>
      <div className="flex-1 overflow-y-auto">{children}</div>
    </div>
  )
}

export function CallDetails({ item, onClose, onCall }: { item: ChatItem; onClose: () => void; onCall?: () => void }) {
  const c = item.call!
  const l = callLabel(c)
  return (
    <Panel title="Call info" onClose={onClose}>
      <div className="m-3 rounded-xl bg-[var(--chat-surface)] p-4">
        <div className="text-sm text-[var(--chat-meta)]">{dayLabel(item.at)}</div>
        <div className="mt-2 flex items-center justify-between">
          <div>
            <div className={cn('text-[15px]', l.missed ? 'text-[#ea0038]' : '')}>{c.theyCalled ? 'Outgoing' : 'Incoming'} · {l.title}</div>
            <div className="text-sm text-[var(--chat-meta)]">{timeLabel(item.at)} · {l.detail}</div>
          </div>
          {onCall ? (
            <button type="button" onClick={onCall} className="rounded-full bg-[var(--chat-green)] px-4 py-2 text-sm font-medium text-white">
              Call
            </button>
          ) : null}
        </div>
      </div>
      {c.transcript ? (
        <div className="m-3 rounded-xl bg-[var(--chat-surface)] p-4">
          <h3 className="mb-2 text-sm font-medium text-[var(--chat-green-dark)]">What was said</h3>
          <p className="whitespace-pre-wrap text-[14.5px] leading-relaxed">{c.transcript}</p>
        </div>
      ) : null}
    </Panel>
  )
}

export function MessageInfo({ item, read, onClose }: { item: ChatItem; read: boolean; onClose: () => void }) {
  return (
    <Panel title="Message info" onClose={onClose}>
      <div className="m-3 rounded-xl bg-[var(--chat-surface)] p-4 text-[15px]">
        <p className="line-clamp-6 whitespace-pre-wrap">{item.text || (item.kind === 'voice' ? 'Voice note' : item.files?.length ? `${item.files.length} file${item.files.length > 1 ? 's' : ''}` : '')}</p>
      </div>
      <div className="m-3 divide-y divide-[var(--chat-line)] rounded-xl bg-[var(--chat-surface)]">
        <div className="p-4">
          <div className="text-sm font-medium text-[var(--chat-blue)]">Read</div>
          <div className="text-sm text-[var(--chat-meta)]">{read ? 'Impulse has read it' : '—'}</div>
        </div>
        <div className="p-4">
          <div className="text-sm font-medium">Delivered</div>
          <div className="text-sm text-[var(--chat-meta)]">
            {dayLabel(item.at)}, {timeLabel(item.at)}
          </div>
        </div>
      </div>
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
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('flex-1 border-b-[3px] py-3 text-sm font-medium capitalize', tab === t ? 'border-[var(--chat-green)] text-[var(--chat-green-dark)]' : 'border-transparent text-[var(--chat-meta)]')}>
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
          <p className="p-8 text-center text-sm text-[var(--chat-meta)]">No photos or videos yet</p>
        )
      ) : tab === 'docs' ? (
        docs.length ? (
          <div className="divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
            {docs.map(({ f, at }) => (
              <a key={f.url} href={f.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 px-4 py-3">
                <span className="flex h-10 w-8 items-center justify-center rounded bg-[#e5534b] text-[9px] font-bold text-white">{fileType(f)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px]">{f.name ?? 'Document'}</span>
                  <span className="text-xs text-[var(--chat-meta)]">{dayLabel(at)}</span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <p className="p-8 text-center text-sm text-[var(--chat-meta)]">No documents yet</p>
        )
      ) : links.length ? (
        <div className="divide-y divide-[var(--chat-line)] bg-[var(--chat-surface)]">
          {links.map(({ link, at }, n) => (
            <a key={n} href={href(link)} target="_blank" rel="noopener noreferrer" className="block px-4 py-3">
              <span className="block break-all text-[14.5px] text-[var(--chat-link)]">{link}</span>
              <span className="text-xs text-[var(--chat-meta)]">{dayLabel(at)}</span>
            </a>
          ))}
        </div>
      ) : (
        <p className="p-8 text-center text-sm text-[var(--chat-meta)]">No links yet</p>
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
  const row = 'flex w-full items-center gap-4 px-4 py-3.5 text-left text-[16px] active:bg-[var(--chat-press)]'
  return (
    <Panel title={p.isGroup ? 'Group info' : 'Contact info'} onClose={p.onClose}>
      <div className="flex flex-col items-center bg-[var(--chat-surface)] px-4 pb-5 pt-6">
        <span className="size-24 overflow-hidden rounded-full bg-ink">
          {p.isGroup ? <GroupFace picture={p.picture} size="xl" /> : <ImpulseAvatar className="size-full" />}
        </span>
        <div className="mt-3 text-[22px] font-semibold">{p.title}</div>
        <div className="text-center text-[14px] text-[var(--chat-meta)]">{p.isGroup ? `Group · ${(p.members?.length ?? 0) + 1} members` : p.subtitle}</div>
        <div className="mt-4 flex gap-3">
          {p.onCall ? (
            <button type="button" onClick={p.onCall} className="flex w-24 flex-col items-center gap-1 rounded-xl bg-[var(--chat-sheet)] py-2.5 text-[13px] text-[var(--chat-green-dark)]">
              <Phone className="size-5" aria-hidden /> Voice
            </button>
          ) : null}
          <button type="button" onClick={p.onSearch} className="flex w-24 flex-col items-center gap-1 rounded-xl bg-[var(--chat-sheet)] py-2.5 text-[13px] text-[var(--chat-green-dark)]">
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
          <span className={cn('relative h-[26px] w-[46px] shrink-0 rounded-full transition-colors', isMuted ? 'bg-[var(--chat-green)]' : 'bg-[var(--chat-switch-off)]')}>
            <span className={cn('absolute top-[3px] size-5 rounded-full bg-[var(--chat-surface)] shadow transition-[left]', isMuted ? 'left-[23px]' : 'left-[3px]')} />
          </span>
        </button>
      </div>
      {p.isGroup ? (
        <div className="mt-2 bg-[var(--chat-surface)]">
          <div className="px-4 pb-1 pt-3 text-[14px] text-[var(--chat-meta)]">{(p.members?.length ?? 0) + 1} members</div>
          <ul className="divide-y divide-[var(--chat-line)]">
            {[...(p.members ?? []).map((m) => ({ ...m, note: '' })), { id: 'impulse', name: 'Impulse', note: 'Assistant' }].map((m) => (
              <li key={m.id} className="flex items-center gap-3.5 px-4 py-2.5">
                <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-ink text-[15px] font-medium text-paper">
                  {m.id === 'impulse' ? <ImpulseAvatar className="size-full" /> : m.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1 truncate text-[16px]">{m.name}</span>
                {m.note ? <span className="text-[13px] text-[var(--chat-meta)]">{m.note}</span> : null}
              </li>
            ))}
          </ul>
          {p.invite ? (
            <button type="button" onClick={() => void (typeof navigator.share === 'function' ? navigator.share({ title: p.title, url: p.invite! }).catch(() => {}) : navigator.clipboard?.writeText(p.invite!).then(() => toast('Invite link copied')))} className={cn(row, 'border-t border-[var(--chat-line)] text-[var(--chat-green-dark)]')}>
              <Link2 className="size-5" aria-hidden /> <span className="flex-1">Invite to group via link</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {p.isGroup ? (
        <div className="mt-2 bg-[var(--chat-surface)]">
          <button type="button" onClick={() => setLeaving(true)} className={cn(row, 'text-[#ea0038]')}>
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
        <Sheet title={`Exit "${p.title}"?`} onClose={() => setLeaving(false)}>
          <p className="px-6 pb-3 text-center text-[14px] text-[var(--chat-meta)]">You stop getting its messages, and the others see that you left. You can come back with its invite link.</p>
          <button type="button" onClick={leave} className="flex w-full items-center justify-center px-5 py-3.5 text-[16px] font-medium text-[#ea0038] active:bg-[var(--chat-press)]">
            Exit group
          </button>
          <button type="button" onClick={() => setLeaving(false)} className="flex w-full items-center justify-center border-t border-[var(--chat-line)] px-5 py-3.5 text-[16px] active:bg-[var(--chat-press)]">
            Cancel
          </button>
        </Sheet>
      ) : null}
    </Panel>
  )
}
