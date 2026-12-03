// WhatsApp's slim bar for a voice note still playing after its chat was left: play or pause, who it is from
// and how far along, the speed, and ✕. A tap on the name goes back to that chat. It is not shown in the chat
// the note belongs to, where its own bubble shows it.
import { useNavigate } from '@tanstack/react-router'
import { Pause, Play, X } from 'lucide-react'
import { clock } from '@/lib/chat'
import { nextRate, stop, toggle, useVoicePlayer } from '@/lib/voice-player'
import { cn } from '@/lib/utils'

export function MiniPlayer({ hideIn, className }: { hideIn?: string; className?: string }) {
  const p = useVoicePlayer()
  const navigate = useNavigate()
  const n = p.note
  if (!n || (hideIn !== undefined && n.thread === hideIn)) return null
  const len = p.len || n.seconds || 0
  const done = len ? Math.min(1, p.at / len) : 0
  const open = () => void navigate(n.thread === 'impulse' || !n.thread ? { to: '/chat' } : { to: '/chat/$id', params: { id: n.thread } })
  return (
    <div role="region" aria-label="Voice note playing" className={cn('chat relative flex h-11 shrink-0 items-center gap-1 border-b border-[var(--chat-line)] bg-[var(--chat-bar)] px-2 text-[var(--chat-ink)]', className)} style={{ animation: 'chat-fade 180ms ease-out both' }}>
      <button type="button" onClick={() => toggle(n)} className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--chat-ink)] active:bg-[var(--chat-press)]" aria-label={p.playing ? 'Pause voice note' : 'Play voice note'}>
        {p.playing ? <Pause className="size-5 fill-current" /> : <Play className="size-5 fill-current" />}
      </button>
      <button type="button" onClick={open} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[14px] font-medium leading-tight">{n.from || 'Voice note'}</span>
        <span className="block text-[12px] tabular-nums leading-tight text-[var(--chat-meta)]">
          {clock(p.at)} / {clock(len)}
        </span>
      </button>
      <button type="button" onClick={nextRate} className="shrink-0 rounded-full bg-[var(--chat-press-strong)] px-2 py-0.5 text-xs font-semibold" aria-label={`Playback speed ${p.rate} times`}>
        {p.rate}×
      </button>
      <button type="button" onClick={stop} className="flex size-9 shrink-0 items-center justify-center rounded-full text-[var(--chat-ink-soft)] active:bg-[var(--chat-press)]" aria-label="Stop voice note">
        <X className="size-5" />
      </button>
      {/* How far along, as a thin line along the bottom. */}
      <span className="absolute inset-x-0 bottom-0 h-[2px] origin-left bg-[var(--chat-green)]" style={{ transform: `scaleX(${done})` }} aria-hidden />
    </div>
  )
}
