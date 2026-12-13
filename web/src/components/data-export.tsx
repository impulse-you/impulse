// /settings/export: ask for a zip of everything Impulse keeps, see it being prepared, download it once it is
// ready (after a fresh code), and the exports asked for before. The page hears when an export becomes ready or
// fails over the tab's live stream (lib/live.ts), so it never asks on a timer.
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { api, ApiError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Card, Empty, Row, Section } from '@/components/ui/card'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { reason, toast } from '@/components/ui/toast'
import { CodeInput } from '@/components/code-input'
import { useMe } from '@/components/shell'
import { onLive, startLive } from '@/lib/live'
import { runningAsApp } from '@/lib/install'
import { habits } from '@/lib/habits'
import { useBackClose } from '@/lib/back'
import { checkTitle, codeSentLine, formatPhone } from '@/lib/phone'
import { expiresLine, historyLine, opensOutside, pageState, type Exports, type ExportView } from '@/lib/data-export'

const KEY = ['exports']

/** Asks for the exports again whenever the live stream says they changed, or comes back after being away. */
function useLiveExports() {
  const qc = useQueryClient()
  useEffect(() => {
    const stop = startLive()
    const off = onLive((e) => {
      if (e.t === 'exports' || e.t === 'ready') void qc.invalidateQueries({ queryKey: KEY }).catch(() => {})
    })
    return () => {
      off()
      stop()
    }
  }, [qc])
}

export function DataExport() {
  useLiveExports()
  const me = useMe()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: KEY, queryFn: () => api<Exports>('/me/exports') })
  const [asking, setAsking] = useState(false)
  const zone = me.data?.user.timeZone
  const state = pageState(list.data)
  const current = list.data?.current

  const ask = async () => {
    if (asking) return
    setAsking(true)
    try {
      const r = await api<{ export: ExportView }>('/me/exports', {})
      qc.setQueryData<Exports>(KEY, (old) => ({ current: r.export, history: [r.export, ...(old?.history ?? []).filter((h) => h.id !== r.export.id)] }))
    } catch (err) {
      toast(reason(err), 'bad')
    }
    setAsking(false)
  }

  if (list.isPending) return <Card><Empty>Loading…</Empty></Card>
  if (list.isError) return <Card><Empty>Your exports could not be loaded. Check your connection and try again.</Empty></Card>
  return (
    <>
      <Card>
        {state === 'none' ? (
          <Row title="Your data in one file" detail="A zip of your conversations and their files, what Impulse knows about you, your tasks, reminders and pages. Vault items are listed by name only." stack>
            <Button size="sm" onClick={() => void ask()} aria-busy={asking}>{asking ? 'Asking…' : 'Request export'}</Button>
          </Row>
        ) : state === 'preparing' ? (
          <div role="status" className="flex items-start gap-3 p-4">
            <Spinner />
            <div>
              <div className="text-body/[inherit] font-medium">Preparing your export.</div>
              <div className="text-small text-ink-soft">We'll message you when it's ready. You can leave this page.</div>
            </div>
          </div>
        ) : state === 'ready' && current ? (
          <Row title="Ready to download" detail={`${expiresLine(current, zone)}.`} stack>
            <DownloadButton exp={current} />
          </Row>
        ) : (
          <Row title="Your export could not be prepared" detail="Something went wrong while it was put together. Please try again." stack>
            <Button size="sm" onClick={() => void ask()} aria-busy={asking}>{asking ? 'Asking…' : 'Try again'}</Button>
          </Row>
        )}
      </Card>

      <Section title="Export history">
        {list.data.history.length ? (
          list.data.history.map((h) => {
            const l = historyLine(h, zone)
            return <Row key={h.id} title={l.title} detail={l.downloaded ? <>{l.detail}<span className="block text-ink-faint">{l.downloaded}</span></> : l.detail} />
          })
        ) : (
          <Empty>You haven't asked for an export yet.</Empty>
        )}
      </Section>
    </>
  )
}

/**
 * Download, behind a fresh code. The code goes when the dialog opens; the six digits are sent by themselves. A
 * right code gives a link that works once, for ten minutes. In a browser it starts downloading at once. In the app
 * installed on a phone it is a link to tap, which opens in the browser: the app and the browser keep separate
 * cookies on an iPhone, and the link needs none.
 */
function DownloadButton({ exp }: { exp: ExportView }) {
  const me = useMe()
  const [open, setOpen] = useState(false)
  const [via, setVia] = useState<string>()
  const [sending, setSending] = useState(false)
  const [again, setAgain] = useState(false)
  const [wait, setWait] = useState(0)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [link, setLink] = useState<string>()
  const outside = opensOutside({ installed: runningAsApp(), phone: habits() !== 'web' })
  // Over the page, the dialog is a step of its own: Back closes it first.
  useBackClose(open, () => setOpen(false))

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait(wait - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  const send = async (resend = false) => {
    setSending(true)
    setError(undefined)
    try {
      const r = await api<{ via: string }>(`/me/exports/${exp.id}/code`, {})
      setVia(r.via)
      setAgain(resend)
      setWait(30)
    } catch (err) {
      setError(reason(err))
    }
    setSending(false)
  }

  const check = async (v: string) => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      const r = await api<{ url: string }>(`/me/exports/${exp.id}/download`, { code: v })
      setLink(r.url)
      // In a browser the file downloads where it is: a download does not leave the page or add a step to Back.
      if (!outside) window.location.assign(r.url)
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? reason(err) : 'Something went wrong.')
      setCode('')
    }
    setBusy(false)
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        size="sm"
        onClick={() => {
          setCode('')
          setVia(undefined)
          setLink(undefined)
          setError(undefined)
          setOpen(true)
          void send()
        }}
      >
        <Download aria-hidden /> Download
      </Button>
      <DialogContent title={link ? (outside ? 'Your download is ready' : 'Your download has started') : checkTitle(via)} description={link ? undefined : via ? codeSentLine(via, me.data?.user.phone ? formatPhone(me.data.user.phone) : 'your number', again) : 'Sending you a code…'} top>
        {link ? (
          outside ? (
            <div className="space-y-4">
              <p className="text-small leading-relaxed text-ink-soft">The download opens in your browser. The link works once, for ten minutes.</p>
              <Button asChild className="w-full">
                <a href={link} target="_blank" rel="noopener">
                  <Download aria-hidden /> Open the download
                </a>
              </Button>
            </div>
          ) : (
            <p role="status" className="text-small leading-relaxed text-ink-soft">The file is saved where your browser keeps downloads. If it didn't start, close this and choose Download again for a new code.</p>
          )
        ) : (
          <div className="space-y-4">
            <CodeInput value={code} onChange={setCode} onComplete={(v) => void check(v)} disabled={busy || !via} errorId={error ? 'export-code-error' : undefined} />
            {busy ? <p role="status" className="flex items-center justify-center gap-2 text-small text-ink-soft"><Spinner /> Checking…</p> : null}
            <ErrorText id="export-code-error">{error}</ErrorText>
            <div className="flex justify-end text-small">
              <button type="button" className="-mx-2 min-h-10 rounded-small px-2 text-ink-soft underline-offset-4 hover:underline disabled:no-underline disabled:opacity-60" disabled={wait > 0 || sending || busy} onClick={() => void send(true)}>
                {wait > 0 ? `Didn't get a code? Send another in ${wait}s` : "Didn't get a code? Send another"}
              </button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
