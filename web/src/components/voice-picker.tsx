// The voice Impulse speaks to this person in (calls and voice notes), and the accent of its English, on Settings' General page.
// Each voice has a short sample to play first. The server makes each sample once and keeps it (voice/notes.ts on the
// server), so playing one costs nothing after the first time anyone hears it. The same choice can be made in chat.
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, Check, Languages, Pause, Play } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Row, Section } from '@/components/ui/card'
import { Select } from '@/components/ui/input'
import { LoadError, Spinner } from '@/components/ui/misc'
import { attempt, toast } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'

interface Voice {
  id: string
  gender: 'male' | 'female'
  sound: string
}
interface Voices {
  voices: Voice[]
  chosen: string
  default: string
  accent: string | null
  accents: string[]
  localAccent: string | null
}

const named = (id: string) => id.charAt(0).toUpperCase() + id.slice(1)
const described = (v: Voice) => `${v.gender === 'male' ? "A man's" : "A woman's"} voice, ${v.sound}`

/**
 * Plays one sample at a time: starting another stops the one playing. The audio element is given the sample's
 * address and told to play within the tap itself: a phone may refuse to play once the tap is a few seconds old, and
 * the first time anyone asks for a sample the server takes a few seconds to make it.
 */
function useSamples() {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState<string>()
  const [loading, setLoading] = useState<string>()
  useEffect(() => () => audio.current?.pause(), [])
  const stop = () => {
    audio.current?.pause()
    audio.current = null
    setPlaying(undefined)
    setLoading(undefined)
  }
  const play = (id: string) => {
    if (playing === id || loading === id) return stop()
    stop()
    const a = new Audio(`/api/voices/${id}/sample`)
    audio.current = a
    setLoading(id)
    const mine = () => audio.current === a
    a.onplaying = () => mine() && (setLoading(undefined), setPlaying(id))
    a.onended = () => mine() && stop()
    a.onerror = () => mine() && (stop(), toast("That sample didn't play. Check your connection and try again.", 'bad'))
    a.play().catch((err: unknown) => {
      // Stopped by another tap is not a failure.
      if (mine() && !(err instanceof DOMException && err.name === 'AbortError')) (stop(), toast("That sample didn't play. Check your connection and try again.", 'bad'))
    })
  }
  return { playing, loading, play }
}

export function VoiceSection() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['voices'], queryFn: () => api<Voices>('/voices') })
  const [open, setOpen] = useState(false)
  const samples = useSamples()

  /** Saves a choice. The page shows it at once and puts the old one back if it fails. */
  const save = async (fields: { voice?: string; accent?: string }, done: string) => {
    const before = qc.getQueryData<Voices>(['voices'])
    if (before) qc.setQueryData<Voices>(['voices'], { ...before, ...(fields.voice ? { chosen: fields.voice } : {}), ...(fields.accent !== undefined ? { accent: fields.accent || null } : {}) })
    const ok = await attempt(() => api('/voices', fields), done)
    if (!ok && before) qc.setQueryData<Voices>(['voices'], before)
    void qc.invalidateQueries({ queryKey: ['voices'] })
  }

  const d = q.data
  const chosen = d?.voices.find((v) => v.id === d.chosen)
  return (
    <Section title="Voice" description="The voice Impulse speaks to you in, on calls and in voice notes. Impulse speaks as a woman when you pick a woman's voice and as a man when you pick a man's. You can also ask for another in chat.">
      {d ? (
        <>
          <Row icon={<AudioLines />} title={chosen ? named(chosen.id) : named(d.chosen)} detail={chosen ? `${described(chosen)}${d.chosen === d.default ? '. The usual one.' : '.'}` : undefined}>
            <Button size="sm" variant="outline" aria-expanded={open} aria-controls="voice-list" onClick={() => setOpen(!open)}>
              {open ? 'Done' : 'Change'}
            </Button>
          </Row>
          {open ? (
            <div id="voice-list" role="radiogroup" aria-label="Voice" className="divide-y divide-line/70">
              {d.voices.map((v) => {
                const on = v.id === d.chosen
                const state = samples.loading === v.id ? 'loading' : samples.playing === v.id ? 'playing' : 'idle'
                return (
                  <div key={v.id} className="flex min-h-14 items-center gap-3 px-4 py-2">
                    <button
                      type="button"
                      className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-surface hover:bg-mist [&_svg]:size-4"
                      aria-label={state === 'playing' ? `Stop the sample of ${named(v.id)}` : `Play a sample of ${named(v.id)}`}
                      aria-busy={state === 'loading'}
                      onClick={() => samples.play(v.id)}
                    >
                      {state === 'loading' ? <Spinner /> : state === 'playing' ? <Pause aria-hidden /> : <Play aria-hidden />}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className="flex min-w-0 flex-1 items-center justify-between gap-3 py-1 text-left"
                      onClick={() => !on && void save({ voice: v.id }, `Impulse now speaks in ${named(v.id)}`)}
                    >
                      <span className="min-w-0">
                        <span className="block text-[15px] font-medium">{named(v.id)}</span>
                        <span className="block text-sm leading-relaxed text-ink-soft">{described(v)}</span>
                      </span>
                      <span className={'grid size-6 shrink-0 place-items-center rounded-full border [&_svg]:size-3.5 ' + (on ? 'border-ink bg-ink text-paper' : 'border-line')} aria-hidden>
                        {on ? <Check /> : null}
                      </span>
                    </button>
                  </div>
                )
              })}
            </div>
          ) : null}
          <Row icon={<Languages />} title="Accent" detail="How Impulse's English sounds in your voice notes. Other languages sound as their own speakers do." stack>
            <Select
              className="w-full sm:w-56"
              aria-label="Accent"
              value={d.accent ?? ''}
              onChange={(e) => void save({ accent: e.target.value }, e.target.value ? `${e.target.value} accent saved` : 'Back to the accent where you live')}
            >
              <option value="">{d.localAccent ? `Where you live (${d.localAccent})` : 'Where you live'}</option>
              {d.accents.map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </Select>
          </Row>
        </>
      ) : q.isError ? (
        <div className="p-3"><LoadError what="voices" retry={() => void q.refetch()} busy={q.isFetching} /></div>
      ) : (
        <RowsSkeleton rows={2} bare />
      )}
    </Section>
  )
}
