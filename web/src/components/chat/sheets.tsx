// The smaller pieces around the conversation: what a press and hold on a message offers (a row of reactions,
// Reply, Copy, Save, Share, Info), the sheet that shows picked files before they are sent with a caption, a
// call's details with what was said, and "Media, links and docs".
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronRight, Copy, Download, FileText, Image as ImageIcon, Info, KeyRound, Link2, Phone, Plus, Reply, Search, SendHorizontal, Settings, Share2, Users, X } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { toast } from '@/components/ui/toast'
import { callLabel, dayLabel, fileType, href, isImage, isVideo, linkify, size, timeLabel, type ChatFile, type ChatItem } from '@/lib/chat'
import { cn } from '@/lib/utils'

export const QUICK = ['👍', '❤️', '😂', '😮', '😢', '🙏']
const MORE = ['👎', '🔥', '🎉', '👏', '💯', '😍', '🤔', '😡', '✅', '❌', '🙌', '👀', '🥳', '😅', '🤝', '💪']

export function ActionSheet({ item, mine, onReact, onReply, onClose, onInfo }: { item: ChatItem; mine: boolean; onReact: (emoji: string) => void; onReply: () => void; onClose: () => void; onInfo: () => void }) {
  const [more, setMore] = useState(false)
  const current = item.reactions?.find((r) => r.from === 'me')?.emoji
  const file = item.files?.[0] ?? item.audio
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const share = async () => {
    try {
      if (file && navigator.canShare) {
        const blob = await (await fetch(file.url)).blob()
        const f = new File([blob], file.name ?? `impulse.${(file.mime.split('/')[1] ?? 'bin').replace('jpeg', 'jpg')}`, { type: file.mime })
        if (navigator.canShare({ files: [f] })) await navigator.share({ files: [f] })
      } else if (navigator.share) await navigator.share({ text: item.text })
    } catch {
      /* closed */
    }
    onClose()
  }
  const act = 'flex w-full items-center gap-4 px-5 py-3.5 text-left text-[15px] hover:bg-black/5'
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Message actions" className="w-full max-w-md rounded-t-2xl bg-white pb-[env(safe-area-inset-bottom)] shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-center gap-1 border-b border-line px-3 py-3">
          {(more ? [...QUICK, ...MORE] : QUICK).map((e) => (
            <button key={e} type="button" onClick={() => onReact(current === e ? '' : e)} className={cn('flex size-11 items-center justify-center rounded-full text-[26px] transition-transform hover:scale-110', current === e ? 'bg-black/10' : '')} aria-label={current === e ? `Remove ${e}` : `React ${e}`}>
              {e}
            </button>
          ))}
          {more ? null : (
            <button type="button" onClick={() => setMore(true)} className="flex size-11 items-center justify-center rounded-full bg-black/5 text-[var(--wa-meta)]" aria-label="More reactions">
              <Plus className="size-5" />
            </button>
          )}
        </div>
        <button type="button" className={act} onClick={onReply}>
          <Reply className="size-5 text-[var(--wa-meta)]" aria-hidden /> Reply
        </button>
        {item.text ? (
          <button type="button" className={act} onClick={() => void navigator.clipboard?.writeText(item.text).finally(onClose)}>
            <Copy className="size-5 text-[var(--wa-meta)]" aria-hidden /> Copy
          </button>
        ) : null}
        {file ? (
          <a className={act} href={file.url} download={file.name ?? ''} target="_blank" rel="noopener noreferrer" onClick={onClose}>
            <Download className="size-5 text-[var(--wa-meta)]" aria-hidden /> Save
          </a>
        ) : null}
        {typeof navigator.share === 'function' ? (
          <button type="button" className={act} onClick={() => void share()}>
            <Share2 className="size-5 text-[var(--wa-meta)]" aria-hidden /> Share
          </button>
        ) : null}
        {mine ? (
          <button type="button" className={act} onClick={onInfo}>
            <Info className="size-5 text-[var(--wa-meta)]" aria-hidden /> Info
          </button>
        ) : null}
      </div>
    </div>
  )
}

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
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full hover:bg-white/10" aria-label="Cancel">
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
              <button type="button" onClick={() => setAt(n)} className={cn('size-14 overflow-hidden rounded-md bg-white/10', n === at ? 'ring-2 ring-[var(--wa-green)]' : '')} aria-label={`Show ${x.name}`}>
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
        <button type="button" disabled={!!big.length} onClick={() => onSend(caption.trim(), list)} className="flex size-12 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white disabled:opacity-40" aria-label="Send">
          <SendHorizontal className="size-5" />
        </button>
      </div>
    </div>
  )
}

/** A full-screen panel with a back arrow: call details, message info, media and links. */
export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-50 flex flex-col bg-[#f0f2f5] sm:inset-y-0 sm:left-auto sm:w-[26rem] sm:border-l sm:border-line sm:shadow-xl">
      <div className="flex items-center gap-4 bg-[var(--wa-head)] px-2 pb-2 pt-[max(0.5rem,var(--status-clear))] text-[var(--wa-head-ink)]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full hover:bg-black/5" aria-label="Back">
          <ArrowLeft className="size-6" />
        </button>
        <h2 className="text-[17px] font-medium">{title}</h2>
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
      <div className="m-3 rounded-xl bg-white p-4">
        <div className="text-sm text-[var(--wa-meta)]">{dayLabel(item.at)}</div>
        <div className="mt-2 flex items-center justify-between">
          <div>
            <div className={cn('text-[15px]', l.missed ? 'text-[#ea0038]' : '')}>{c.theyCalled ? 'Outgoing' : 'Incoming'} · {l.title}</div>
            <div className="text-sm text-[var(--wa-meta)]">{timeLabel(item.at)} · {l.detail}</div>
          </div>
          {onCall ? (
            <button type="button" onClick={onCall} className="rounded-full bg-[var(--wa-green)] px-4 py-2 text-sm font-medium text-white">
              Call
            </button>
          ) : null}
        </div>
      </div>
      {c.transcript ? (
        <div className="m-3 rounded-xl bg-white p-4">
          <h3 className="mb-2 text-sm font-medium text-[var(--wa-green-dark)]">What was said</h3>
          <p className="whitespace-pre-wrap text-[14.5px] leading-relaxed">{c.transcript}</p>
        </div>
      ) : null}
    </Panel>
  )
}

export function MessageInfo({ item, read, onClose }: { item: ChatItem; read: boolean; onClose: () => void }) {
  return (
    <Panel title="Message info" onClose={onClose}>
      <div className="m-3 rounded-xl bg-white p-4 text-[15px]">
        <p className="line-clamp-6 whitespace-pre-wrap">{item.text || (item.kind === 'voice' ? 'Voice note' : item.files?.length ? `${item.files.length} file${item.files.length > 1 ? 's' : ''}` : '')}</p>
      </div>
      <div className="m-3 divide-y divide-line rounded-xl bg-white">
        <div className="p-4">
          <div className="text-sm font-medium text-[var(--wa-blue)]">Read</div>
          <div className="text-sm text-[var(--wa-meta)]">{read ? 'Impulse has read it' : '—'}</div>
        </div>
        <div className="p-4">
          <div className="text-sm font-medium">Delivered</div>
          <div className="text-sm text-[var(--wa-meta)]">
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
      <div className="sticky top-0 flex bg-[var(--wa-head)]" role="tablist">
        {(['media', 'docs', 'links'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn('flex-1 border-b-[3px] py-3 text-sm font-medium capitalize', tab === t ? 'border-[var(--wa-green)] text-[var(--wa-green-dark)]' : 'border-transparent text-[var(--wa-meta)]')}>
            {t}
          </button>
        ))}
      </div>
      {tab === 'media' ? (
        media.length ? (
          <div className="grid grid-cols-3 gap-0.5 p-0.5 sm:grid-cols-4">
            {media.map(({ f }) => (
              <button key={f.url} type="button" onClick={() => onOpen(f)} className="aspect-square overflow-hidden bg-black/10" aria-label="Open">
                {isVideo(f) ? <video src={`${f.url}#t=0.1`} muted preload="metadata" className="size-full object-cover" /> : <img src={f.url} alt="" loading="lazy" className="size-full object-cover" />}
              </button>
            ))}
          </div>
        ) : (
          <p className="p-8 text-center text-sm text-[var(--wa-meta)]">No photos or videos yet</p>
        )
      ) : tab === 'docs' ? (
        docs.length ? (
          <div className="divide-y divide-line bg-white">
            {docs.map(({ f, at }) => (
              <a key={f.url} href={f.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-3 px-4 py-3">
                <span className="flex h-10 w-8 items-center justify-center rounded bg-[#e5534b] text-[9px] font-bold text-white">{fileType(f)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px]">{f.name ?? 'Document'}</span>
                  <span className="text-xs text-[var(--wa-meta)]">{dayLabel(at)}</span>
                </span>
              </a>
            ))}
          </div>
        ) : (
          <p className="p-8 text-center text-sm text-[var(--wa-meta)]">No documents yet</p>
        )
      ) : links.length ? (
        <div className="divide-y divide-line bg-white">
          {links.map(({ link, at }, n) => (
            <a key={n} href={href(link)} target="_blank" rel="noopener noreferrer" className="block px-4 py-3">
              <span className="block break-all text-[14.5px] text-[var(--wa-link)]">{link}</span>
              <span className="text-xs text-[var(--wa-meta)]">{dayLabel(at)}</span>
            </a>
          ))}
        </div>
      ) : (
        <p className="p-8 text-center text-sm text-[var(--wa-meta)]">No links yet</p>
      )}
    </Panel>
  )
}

/** "Contact info" (or "Group info"), as WhatsApp opens on a tap of the name: the picture, call and search, and the rest of the app. */
export function AboutPanel(p: { title: string; subtitle: string; isGroup: boolean; invite?: string; onClose: () => void; onCall?: () => void; onSearch: () => void; onMedia: () => void }) {
  const row = 'flex w-full items-center gap-4 px-4 py-3.5 text-left text-[16px]'
  return (
    <Panel title={p.isGroup ? 'Group info' : 'Contact info'} onClose={p.onClose}>
      <div className="flex flex-col items-center bg-white px-4 pb-5 pt-6">
        <span className="size-24 overflow-hidden rounded-full bg-ink">
          {p.isGroup ? <span className="flex size-full items-center justify-center text-4xl font-medium text-paper">{p.title.slice(0, 1).toUpperCase()}</span> : <img src="/brand/impulse-icon-dark.svg" alt="" className="size-full" />}
        </span>
        <div className="mt-3 text-[22px] font-semibold">{p.title}</div>
        <div className="text-[14px] text-[var(--wa-meta)]">{p.subtitle}</div>
        <div className="mt-4 flex gap-3">
          {p.onCall ? (
            <button type="button" onClick={p.onCall} className="flex w-24 flex-col items-center gap-1 rounded-xl bg-[#f0f2f5] py-2.5 text-[13px] text-[var(--wa-green-dark)]">
              <Phone className="size-5" aria-hidden /> Voice
            </button>
          ) : null}
          <button type="button" onClick={p.onSearch} className="flex w-24 flex-col items-center gap-1 rounded-xl bg-[#f0f2f5] py-2.5 text-[13px] text-[var(--wa-green-dark)]">
            <Search className="size-5" aria-hidden /> Search
          </button>
        </div>
      </div>
      <div className="mt-2 divide-y divide-line bg-white">
        <button type="button" onClick={p.onMedia} className={row}>
          <ImageIcon className="size-5 text-[var(--wa-meta)]" aria-hidden /> <span className="flex-1">Media, links and docs</span> <ChevronRight className="size-4 text-[var(--wa-meta)]" aria-hidden />
        </button>
        {p.isGroup && p.invite ? (
          <button type="button" onClick={() => void navigator.clipboard?.writeText(p.invite!).then(() => toast('Invite link copied'))} className={row}>
            <Link2 className="size-5 text-[var(--wa-meta)]" aria-hidden /> <span className="flex-1">Copy invite link</span>
          </button>
        ) : null}
      </div>
      <div className="mt-2 divide-y divide-line bg-white">
        {[
          { to: '/connections', label: 'Connections', icon: Users },
          { to: '/vault', label: 'Vault', icon: KeyRound },
          { to: '/settings', label: 'Settings', icon: Settings },
        ].map((l) => (
          <Link key={l.to} to={l.to} className={row}>
            <l.icon className="size-5 text-[var(--wa-meta)]" aria-hidden /> <span className="flex-1">{l.label}</span> <ChevronRight className="size-4 text-[var(--wa-meta)]" aria-hidden />
          </Link>
        ))}
      </div>
    </Panel>
  )
}
