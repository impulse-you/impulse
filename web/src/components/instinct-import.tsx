// "Bring your data from Instinct" in Data and privacy: the zip Instinct's own Download my data gives goes up as it
// is (POST /api/me/import/instinct, src/import/wire.ts), and Impulse messages the person once it has read it. The
// server checks the file is an Instinct export before keeping it, so a wrong file is answered here at once.
import { useRef, useState } from 'react'
import { FileUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Row } from '@/components/ui/card'
import { toast } from '@/components/ui/toast'

/** Sends the file's bytes, reporting how much has gone. Answers the server's error words when it refuses. */
function send(file: File, onProgress: (share: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', '/api/me/import/instinct')
    x.withCredentials = true
    x.setRequestHeader('content-type', 'application/zip')
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) return resolve()
      let said: string | undefined
      try {
        said = (JSON.parse(x.responseText) as { error?: string }).error
      } catch {}
      reject(new Error(said ?? "That file didn't go through. Try again."))
    }
    x.onerror = () => reject(new Error("That file didn't go through. Check your connection and try again."))
    x.send(file)
  })
}

const IDLE = 'Choose the zip file Instinct gave you when you downloaded your data. Impulse learns what Instinct knew about you.'
const DONE = 'Got it. Impulse will message you once it has brought everything over.'

export function InstinctImportRow() {
  const input = useRef<HTMLInputElement>(null)
  const [share, setShare] = useState<number | undefined>()
  const [done, setDone] = useState(false)
  const busy = share !== undefined
  const pick = async (file: File | undefined) => {
    if (!file) return
    setDone(false)
    setShare(0)
    try {
      await send(file, setShare)
      setDone(true)
      toast(DONE)
    } catch (e) {
      toast((e as Error).message, 'bad')
    } finally {
      setShare(undefined)
      if (input.current) input.current.value = ''
    }
  }
  return (
    <Row wide icon={<FileUp />} title="Bring your data from Instinct" detail={busy ? `Sending your file, ${Math.round((share ?? 0) * 100)}% done.` : done ? DONE : IDLE}>
      <input ref={input} type="file" accept=".zip,application/zip" className="hidden" onChange={(e) => void pick(e.target.files?.[0])} aria-label="Instinct export file" />
      <Button size="sm" variant="outline" aria-busy={busy} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Sending…' : 'Choose file'}
      </Button>
    </Row>
  )
}
