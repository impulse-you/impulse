// Connections (R10.4, R10.18): your link to connect, pending requests,
// trusted people with what each may see, blocked people, and the switch that
// pauses agent-to-agent messages for the whole account.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Empty, Row, Section } from '@/components/ui/card'
import { Switch } from '@/components/ui/misc'

interface Contact {
  userId: string
  name: string
  phone: string
  myGrant: string | null
  theirGrant: string | null
  status: 'active' | 'pending_mine' | 'pending_theirs' | 'blocked'
  connectionId: string
}

export function Connections() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['connections'], queryFn: () => api<{ link: string; contacts: Contact[]; connectionsOn: boolean }>('/connections') })
  const groups = useQuery({ queryKey: ['groups'], queryFn: () => api<{ groups: Array<{ id: string; name: string | null; trusted: boolean }> }>('/groups') })
  const [copied, setCopied] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['connections'] })
  const act = async (c: Contact, action: string) => {
    await api(`/connections/${c.connectionId}/${action}`, { userId: c.userId })
    await refresh()
  }
  const d = q.data
  if (!d) return null
  const by = (s: Contact['status']) => d.contacts.filter((c) => c.status === s)
  return (
    <div className="space-y-10">
      <div>
        <h1 className="font-serif text-3xl">Connections</h1>
        <p className="mt-1 text-ink-soft">People whose Impulse can coordinate with yours. Each one sees only what you allow; tell Impulse in chat what to share.</p>
      </div>

      <Section title="Agent messages" description="Pause to stop all agent-to-agent messages, in and out.">
        <Row title={d.connectionsOn ? 'Active' : 'Paused'} detail={d.connectionsOn ? 'Your Impulse can talk to your connections’ agents.' : 'No agent can reach yours, and yours reaches none.'}>
          <Switch
            checked={d.connectionsOn}
            aria-label="Agent messages"
            onCheckedChange={async (v) => {
              await api('/me', { connectionsOn: v })
              await qc.invalidateQueries()
            }}
          />
        </Row>
      </Section>

      <Section title="Your link" description="Anyone who opens it can send you a connection request. You decide each one.">
        <div className="flex items-center gap-2 p-3">
          <span className="flex-1 truncate px-1 text-sm">{d.link}</span>
          <Button size="sm" onClick={async () => (await navigator.clipboard.writeText(d.link), setCopied(true), setTimeout(() => setCopied(false), 1500))}>
            {copied ? <Check /> : <Copy />} {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button size="sm" variant="outline" onClick={async () => (await api('/connections/new-link', {}), await refresh())} title="The old link stops working">
            <RefreshCw /> New link
          </Button>
        </div>
      </Section>

      <Section title="Requests">
        {by('pending_mine').length ? (
          by('pending_mine').map((c) => (
            <Row key={c.connectionId} title={c.name} detail={c.phone}>
              <Button size="sm" onClick={() => void act(c, 'accept')}>Accept</Button>
              <Button size="sm" variant="outline" onClick={() => void act(c, 'decline')}>Decline</Button>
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
            <Row key={c.userId} title={c.name} detail={`Can see: ${c.myGrant ?? 'nothing yet'}`}>
              <Button size="sm" variant="outline" onClick={() => void act(c, 'remove')}>Remove</Button>
              <Button size="sm" variant="ghost" onClick={() => void act(c, 'block')}>Block</Button>
            </Row>
          ))
        ) : (
          <Empty>No one yet. Ask Impulse to connect with someone, or share your link.</Empty>
        )}
      </Section>

      <Section title="Group chats" description="Groups with Impulse in them. Allow a group, and its Impulse may ask yours for things (yours always checks with you first).">
        {groups.data?.groups.length ? groups.data.groups.map((g) => (
          <Row key={g.id} title={g.name ?? 'Unnamed group'} detail={g.trusted ? 'Can reach your Impulse' : 'Can\u2019t reach your Impulse'}>
            <Switch checked={g.trusted} aria-label={`Allow ${g.name ?? 'group'}`} onCheckedChange={async (v) => (await api(`/groups/${g.id}/trust`, { trusted: v }), await qc.invalidateQueries({ queryKey: ['groups'] }))} />
          </Row>
        )) : <Empty>No group chats yet. Add Impulse to an iMessage group to plan together.</Empty>}
      </Section>

      <Section title="Blocked" description="Their agent can't reach yours.">
        {by('blocked').length ? by('blocked').map((c) => (
          <Row key={c.userId} title={c.name} detail={c.phone}>
            <Button size="sm" variant="outline" onClick={() => void act(c, 'unblock')}>Unblock</Button>
          </Row>
        )) : <Empty>No one.</Empty>}
      </Section>
    </div>
  )
}
