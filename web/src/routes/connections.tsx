// Connections (R10.4, R10.18): your link to connect, pending requests,
// trusted people with what each may see, blocked people, and the switch that
// pauses agent-to-agent messages for the whole account.
import { CALL_THEIR, REACH, callTheir, callable } from '../../../shared/trusted.ts'
import { CallSheet } from '@/components/call-sheet'
import { handOff } from '@/lib/back'
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { canChat } from '@/lib/install'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Copy, Phone, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Confirm, Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { LoadError, Switch } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'
import { formatPhone } from '@/lib/phone'

interface Contact {
  userId: string
  name: string
  phone: string
  myGrant: string | null
  theirGrant: string | null
  status: 'active' | 'pending_mine' | 'pending_theirs' | 'blocked'
  connectionId: string
}
interface Data { link: string; contacts: Contact[]; connectionsOn: boolean }
interface Groups { groups: Array<{ id: string; name: string | null; trusted: boolean; channel?: string }> }

export function Connections() {
  useTitle('Connections')
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['connections'], queryFn: () => api<Data>('/connections') })
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Groups>('/groups') })
  const [copied, setCopied] = useState(false)
  const [pending, setPending] = useState<string>()
  const [picked, setPicked] = useState<Contact>()
  const [newLink, setNewLink] = useState(false)
  // The call to a trusted person's Impulse, opened from their sheet.
  const [calling, setCalling] = useState<Contact>()
  const refresh = () => qc.invalidateQueries({ queryKey: ['connections'] })
  const act = async (c: Contact, action: string, done: string) => {
    setPending(`${c.connectionId}:${action}`)
    if (await attempt(() => api(`/connections/${c.connectionId}/${action}`, { userId: c.userId }), done)) await refresh()
    setPending(undefined)
  }
  const busy = (c: Contact, action: string) => pending === `${c.connectionId}:${action}`
  const d = q.data
  const by = (s: Contact['status']) => (d?.contacts ?? []).filter((c) => c.status === s)
  const heading = (
    <div>
      <h1 className="font-serif text-title max-sm:sr-only">Connections</h1>
      <p className="mt-1 leading-relaxed text-ink-soft">People whose Impulse can coordinate with yours. Each sees only what you allow.</p>
    </div>
  )
  if (!d) {
    return (
      <div className="space-y-10">
        {heading}
        {q.isError ? <LoadError what="your connections" retry={() => void q.refetch()} busy={q.isFetching} /> : <div role="status" aria-busy="true" className="space-y-10"><span className="sr-only">Loading</span><RowsSkeleton rows={1} /><RowsSkeleton rows={3} /></div>}
      </div>
    )
  }
  return (
    <div className="space-y-10">
      {heading}

      <Section title="Agent messages">
        <Row title={d.connectionsOn ? 'Active' : 'Paused'} detail={d.connectionsOn ? REACH.on : REACH.off}>
          <Switch
            checked={d.connectionsOn}
            aria-label="Agent messages"
            onCheckedChange={async (v) => {
              // The switch moves at once and goes back if the change did not take.
              qc.setQueryData<Data>(['connections'], { ...d, connectionsOn: v })
              if (!(await attempt(() => api('/me', { connectionsOn: v })))) qc.setQueryData<Data>(['connections'], d)
              void qc.invalidateQueries({ queryKey: ['connections'] })
              void qc.invalidateQueries({ queryKey: ['me'] })
            }}
          />
        </Row>
      </Section>

      <Section title="Your link" description="Anyone with it can ask to connect. You decide each one.">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <span className="min-w-0 flex-1 basis-48 truncate px-1 text-small">{d.link}</span>
          <Button
            size="sm"
            onClick={() =>
              void attempt(async () => {
                await navigator.clipboard.writeText(d.link)
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }, 'Link copied')
            }
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />} {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setNewLink(true)}>
            <RefreshCw aria-hidden /> New link
          </Button>
        </div>
      </Section>

      <Section title="Requests">
        {by('pending_mine').length ? (
          by('pending_mine').map((c) => (
            <Row key={c.connectionId} title={c.name} detail={formatPhone(c.phone)} stack>
              <Button size="sm" aria-label={`Accept ${c.name}`} aria-busy={busy(c, 'accept')} onClick={() => void act(c, 'accept', `${c.name} is now connected`)}>Accept</Button>
              <Button size="sm" variant="outline" aria-label={`Decline ${c.name}`} aria-busy={busy(c, 'decline')} onClick={() => void act(c, 'decline', 'Request declined')}>Decline</Button>
            </Row>
          ))
        ) : (
          <Empty>No requests.</Empty>
        )}
        {by('pending_theirs').map((c) => <Row key={c.connectionId} title={c.name} detail="Waiting for them to accept" />)}
      </Section>

      <Section title="Trusted people">
        {by('active').length ? (
          // One short line each, as Instinct shows them: what each may see is the same default for everyone, and
          // Impulse explains it when asked. Tapping a person offers to remove or block them.
          by('active').map((c) => (
            // The row opens the person's sheet. The call button beside it is its own control, as in the Android app's
            // Trusted Network, so calling one of many people is one tap and not a long list to read.
            <div key={c.userId} className="flex items-center hover:bg-mist/60">
              <button type="button" onClick={() => setPicked(c)} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 py-3 pl-4 pr-2 text-left" aria-label={`${c.name}, ${formatPhone(c.phone)}`}>
                <Initials name={c.name} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body/[inherit] font-medium">{c.name}</span>
                  <span className="block truncate text-small text-ink-soft">{formatPhone(c.phone)}</span>
                </span>
              </button>
              {d.connectionsOn ? (
                <button type="button" onClick={() => setCalling(c)} aria-label={callTheir(c.name.split(' ')[0] || c.name)} title={callTheir(c.name.split(' ')[0] || c.name)} className="mr-1 flex size-11 shrink-0 items-center justify-center rounded-full text-ink hover:bg-mist">
                  <Phone className="size-5" strokeWidth={1.75} />
                </button>
              ) : null}
              <button type="button" onClick={() => setPicked(c)} tabIndex={-1} aria-hidden className="flex h-14 w-9 shrink-0 items-center justify-start">
                <ChevronRight className="size-5 text-ink-faint" />
              </button>
            </div>
          ))
        ) : (
          <Empty>No one yet. Share your link, or ask Impulse to connect with someone.</Empty>
        )}
      </Section>

      <Section title="Group chats" description="A group you allow can ask your Impulse for things, and your Impulse asks you before it answers.">
        {groups.data ? (
          groups.data.groups.length ? (
            groups.data.groups.map((g) => (
              <Row
                key={g.id}
                title={g.channel === 'app' && canChat() ? <Link to="/chat/$id" params={{ id: g.id }} className="-my-1 inline-block py-1 underline-offset-2 hover:underline">{g.name ?? 'Unnamed group'}</Link> : (g.name ?? 'Unnamed group')}
                detail={`${g.channel === 'app' ? 'In Chat' : g.channel === 'imessage' ? 'On iMessage' : ''}${g.channel === 'app' || g.channel === 'imessage' ? ' · ' : ''}${g.trusted ? 'Can reach your Impulse' : 'Can’t reach your Impulse'}`}
              >
                <Switch
                  checked={g.trusted}
                  aria-label={`Allow ${g.name ?? 'unnamed group'}`}
                  onCheckedChange={async (v) => {
                    const before = groups.data
                    qc.setQueryData<Groups>(['groups'], { groups: before.groups.map((x) => (x.id === g.id ? { ...x, trusted: v } : x)) })
                    if (!(await attempt(() => api(`/groups/${g.id}/trust`, { trusted: v })))) qc.setQueryData<Groups>(['groups'], before)
                    void qc.invalidateQueries({ queryKey: ['groups'] })
                  }}
                />
              </Row>
            ))
          ) : (
            // Group chats now live in Chat too (issue #172): say where to start one, wherever this page is open.
            <Empty>
              {canChat() ? (
                <>
                  No group chats yet. <Link to="/chats" className="underline">Start one in Chat</Link>, or add Impulse to an iMessage group, to plan together.
                </>
              ) : (
                'No group chats yet. Start one in the Impulse app (add it to your Home Screen from Settings), or add Impulse to an iMessage group, to plan together.'
              )}
            </Empty>
          )
        ) : groups.isError ? (
          <div className="p-3"><LoadError what="your group chats" retry={() => void groups.refetch()} busy={groups.isFetching} /></div>
        ) : (
          <RowsSkeleton rows={1} bare />
        )}
      </Section>

      <Section title="Blocked">
        {by('blocked').length ? by('blocked').map((c) => (
          <Row key={c.userId} title={c.name} detail={formatPhone(c.phone)}>
            <Button size="sm" variant="outline" aria-label={`Unblock ${c.name}`} aria-busy={busy(c, 'unblock')} onClick={() => void act(c, 'unblock', `${c.name} unblocked`)}>Unblock</Button>
          </Row>
        )) : <Empty>No one.</Empty>}
      </Section>

      <Dialog open={!!picked} onOpenChange={(o) => !o && setPicked(undefined)}>
        <DialogContent title={picked?.name ?? ''} description={picked ? formatPhone(picked.phone) : undefined}>
          <div className="mt-2 grid gap-3">
            {picked && callable(d).some((c) => c.userId === picked.userId) ? <Button onClick={() => handOff(() => setPicked(undefined), () => setCalling(picked))}>{CALL_THEIR}</Button> : null}
            <Button variant="outline" aria-busy={picked ? busy(picked, 'remove') : undefined} onClick={async () => { if (picked) { await act(picked, 'remove', `${picked.name} removed`); setPicked(undefined) } }}>Remove from trusted people</Button>
            <Button className="bg-bad/10 text-bad hover:bg-bad/15" aria-busy={picked ? busy(picked, 'block') : undefined} onClick={async () => { if (picked) { await act(picked, 'block', `${picked.name} blocked`); setPicked(undefined) } }}>Block</Button>
            <DialogClose asChild><Button variant="link" className="underline">Cancel</Button></DialogClose>
          </div>
        </DialogContent>
      </Dialog>
      {calling ? <CallSheet to={calling} onClose={() => setCalling(undefined)} /> : null}
      <Confirm
        open={newLink}
        onOpenChange={setNewLink}
        title="Make a new link?"
        description="Your current link stops working at once. Anyone you gave it to will need the new one."
        action="Make a new link"
        onConfirm={async () => {
          if (await attempt(() => api('/connections/new-link', {}), 'New link ready')) await refresh()
        }}
      />
    </div>
  )
}

/** A person's initials in a soft square, where a photo would be. */
function Initials({ name }: { name: string }) {
  const letters = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?'
  return <span className="grid size-10 shrink-0 place-items-center rounded-card bg-mist text-small text-ink-soft" aria-hidden>{letters}</span>
}
