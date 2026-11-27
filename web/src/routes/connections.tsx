// Connections (R10.4, R10.18): your link to connect, pending requests,
// trusted people with what each may see, blocked people, and the switch that
// pauses agent-to-agent messages for the whole account.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Confirm } from '@/components/ui/dialog'
import { LoadError, Switch } from '@/components/ui/misc'
import { attempt } from '@/components/ui/toast'
import { RowsSkeleton } from '@/components/shell'
import { useTitle } from '@/lib/page'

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
interface Groups { groups: Array<{ id: string; name: string | null; trusted: boolean }> }

export function Connections() {
  useTitle('Connections')
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['connections'], queryFn: () => api<Data>('/connections') })
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<Groups>('/groups') })
  const [copied, setCopied] = useState(false)
  const [pending, setPending] = useState<string>()
  const [ask, setAsk] = useState<{ c: Contact; action: 'remove' | 'block' }>()
  const [newLink, setNewLink] = useState(false)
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
      <h1 className="font-serif text-3xl">Connections</h1>
      <p className="mt-1 leading-relaxed text-ink-soft">People whose Impulse can coordinate with yours. Each one sees only what you allow; tell Impulse in chat what to share.</p>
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

      <Section title="Agent messages" description="Pause to stop all agent-to-agent messages, in and out.">
        <Row title={d.connectionsOn ? 'Active' : 'Paused'} detail={d.connectionsOn ? 'Your Impulse can talk to your connections’ agents.' : 'No agent can reach yours, and yours reaches none.'}>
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

      <Section title="Your link" description="Anyone who opens it can send you a connection request. You decide each one.">
        <div className="flex flex-wrap items-center gap-2 p-3">
          <span className="min-w-0 flex-1 basis-48 truncate px-1 text-sm">{d.link}</span>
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
            <Row key={c.connectionId} title={c.name} detail={c.phone} stack>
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
          by('active').map((c) => (
            <Row key={c.userId} title={c.name} detail={`Can see: ${c.myGrant ?? 'nothing yet'}`} stack>
              <Button size="sm" variant="outline" aria-label={`Remove ${c.name}`} onClick={() => setAsk({ c, action: 'remove' })}>Remove</Button>
              <Button size="sm" variant="ghost" aria-label={`Block ${c.name}`} onClick={() => setAsk({ c, action: 'block' })}>Block</Button>
            </Row>
          ))
        ) : (
          <Empty>No one yet. Ask Impulse to connect with someone, or share your link.</Empty>
        )}
      </Section>

      <Section title="Group chats" description="Groups with Impulse in them. Allow a group, and its Impulse may ask yours for things (yours always checks with you first).">
        {groups.data ? (
          groups.data.groups.length ? (
            groups.data.groups.map((g) => (
              <Row key={g.id} title={g.name ?? 'Unnamed group'} detail={g.trusted ? 'Can reach your Impulse' : 'Can’t reach your Impulse'}>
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
            <Empty>No group chats yet. Add Impulse to an iMessage group to plan together.</Empty>
          )
        ) : groups.isError ? (
          <div className="p-3"><LoadError what="your group chats" retry={() => void groups.refetch()} busy={groups.isFetching} /></div>
        ) : (
          <RowsSkeleton rows={1} bare />
        )}
      </Section>

      <Section title="Blocked" description="Their agent can't reach yours.">
        {by('blocked').length ? by('blocked').map((c) => (
          <Row key={c.userId} title={c.name} detail={c.phone}>
            <Button size="sm" variant="outline" aria-label={`Unblock ${c.name}`} aria-busy={busy(c, 'unblock')} onClick={() => void act(c, 'unblock', `${c.name} unblocked`)}>Unblock</Button>
          </Row>
        )) : <Empty>No one.</Empty>}
      </Section>

      <Confirm
        open={!!ask}
        onOpenChange={(o) => !o && setAsk(undefined)}
        title={ask?.action === 'block' ? `Block ${ask.c.name}?` : `Remove ${ask?.c.name ?? ''}?`}
        description={ask?.action === 'block' ? 'Their Impulse will not be able to reach yours, and they cannot send you a new request. You can unblock them later.' : 'Your Impulse and theirs stop coordinating, and what you shared with them is no longer available to their Impulse. You can connect again later.'}
        action={ask?.action === 'block' ? 'Block' : 'Remove'}
        onConfirm={async () => {
          if (ask) await act(ask.c, ask.action, ask.action === 'block' ? `${ask.c.name} blocked` : `${ask.c.name} removed`)
        }}
      />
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
