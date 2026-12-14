// The probe: how well the model does on this phone, measured on the phone. It routes the labelled requests the
// computer's check uses (local/probe/requests.ts), times an answer, and runs one live web search in Impulse's browser,
// then shows the numbers and copies them, so a phone can be compared with the computer and with the bar Vivek sets.
// For building Impulse only: it exists in a development build and sends anyone else back to the chat.
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { Redirect, router } from 'expo-router'
import * as Clipboard from 'expo-clipboard'
import { ChevronLeft } from 'lucide-react-native'
import { claim, release } from '@/local/browser/driver'
import { findOut } from '@/local/browser/search'
import { route } from '@/local/engine/turn'
import { theModel } from '@/local/model'
import { tokensOf } from '@/local/model/types'
import { REQUESTS } from '@/local/probe/requests'
import { Button, ErrorLine, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { useTheme } from '@/theme'

interface Result { routed?: { right: number; total: number; msEach: number; misses: string[] }; speed?: { tokens: number; seconds: number }; search?: { sources: number; seconds: number; captcha: boolean } }

export default function Probe() {
  const { c } = useTheme()
  const [busy, setBusy] = useState<string>()
  const [done, setDone] = useState(0)
  const [r, setR] = useState<Result>({})
  const [error, setError] = useState<string>()
  if (!__DEV__) return <Redirect href="/" />

  const go = async () => {
    setError(undefined)
    setR({})
    const model = await theModel()
    if (!model) return setError('The model is not ready yet.')
    try {
      setBusy('Routing the labelled requests')
      const misses: string[] = []
      let started = Date.now()
      for (let i = 0; i < REQUESTS.length; i++) {
        const [text, want] = REQUESTS[i]!
        const got = await route(model, text, '')
        if (got.kind !== want) misses.push(`${want} became ${got.kind}: ${text}`)
        setDone(i + 1)
      }
      const routed = { right: REQUESTS.length - misses.length, total: REQUESTS.length, msEach: Math.round((Date.now() - started) / REQUESTS.length), misses }
      setR((x) => ({ ...x, routed }))

      setBusy('Timing an answer')
      started = Date.now()
      const answer = await model.ask({ system: 'You are a helpful assistant.', prompt: 'In about eighty words, say how to plan a relaxed weekend in a city you do not know.', maxTokens: 160, lane: 'chat' })
      const speed = { tokens: tokensOf(answer), seconds: Math.round((Date.now() - started) / 100) / 10 }
      setR((x) => ({ ...x, speed }))

      setBusy('Searching the web in the browser')
      if (!claim('probe', 'Probe')) throw new Error('The browser is in use by a task. Try again when it is done.')
      try {
        started = Date.now()
        const found = await findOut(model, 'What time does the Museum of Modern Art in New York open on Saturdays?')
        setR((x) => ({ ...x, search: { sources: found.sources.length, seconds: Math.round((Date.now() - started) / 1000), captcha: !!found.captcha } }))
      } finally {
        release('probe')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(undefined)
    }
  }

  const summary = [
    r.routed && `Routing: ${r.routed.right} of ${r.routed.total} right (${Math.round((r.routed.right / r.routed.total) * 100)} percent), ${r.routed.msEach} ms each`,
    r.speed && `Answer: about ${r.speed.tokens} tokens in ${r.speed.seconds} s (${Math.round(r.speed.tokens / Math.max(r.speed.seconds, 0.1))} a second, reading included)`,
    r.search && `Search: ${r.search.sources} pages read in ${r.search.seconds} s${r.search.captcha ? ', after a human check' : ''}`,
    ...(r.routed?.misses ?? []),
  ].filter(Boolean).join('\n')

  return (
    <Screen edges={['top']}>
      <SheetTop title="Probe" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <View style={{ paddingHorizontal: 4, gap: 8 }}>
          <T tone="soft">Measures the model on this phone: {REQUESTS.length} labelled requests routed, one answer timed, and one live search in the browser.</T>
          <Button label={busy ? `${busy}${busy.startsWith('Routing') ? `, ${done} of ${REQUESTS.length}` : ''}` : 'Run the probe'} busy={!!busy} onPress={() => void go()} />
          <ErrorLine>{error}</ErrorLine>
        </View>
        {summary ? (
          <>
            <Heading>Results</Heading>
            <Card>
              {r.routed ? <Row label="Routing" value={`${Math.round((r.routed.right / r.routed.total) * 100)}%`} sub={`${r.routed.right} of ${r.routed.total}, ${r.routed.msEach} ms each`} /> : null}
              {r.speed ? <Row label="Answer speed" value={`${Math.round(r.speed.tokens / Math.max(r.speed.seconds, 0.1))}/s`} sub={`${r.speed.tokens} tokens in ${r.speed.seconds} s`} /> : null}
              {r.search ? <Row label="Web search" value={`${r.search.seconds} s`} sub={`${r.search.sources} pages read`} /> : null}
              <Row label="Copy the results" onPress={() => void Clipboard.setStringAsync(summary)} />
            </Card>
            {r.routed?.misses.length ? <T v="small" tone="faint" style={{ paddingHorizontal: 4 }}>{r.routed.misses.join('\n')}</T> : null}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  )
}
