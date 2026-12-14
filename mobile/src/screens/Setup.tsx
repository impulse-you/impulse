// The first screen until Impulse can think on this phone: Impulse's mark, one line on what it is, and the one thing
// left to do (download its model, with progress), or plainly why this phone cannot run it.
import { useEffect } from 'react'
import { AppState, View } from 'react-native'
import { gb, SETUP } from '@shared/ondevice'
import { RADIUS, TYPE } from '@shared/tokens'
import { check, pauseDownload, startDownload, useSetup } from '@/local/setup'
import { SPARE_BYTES, smallest } from '@/local/model/pick'
import { Mark } from '@/ui/Mark'
import { Button, Screen, T } from '@/ui/kit'
import { F, useTheme } from '@/theme'

export default function Setup() {
  const { c } = useTheme()
  const s = useSetup()
  useEffect(() => {
    void check()
    const sub = AppState.addEventListener('change', (now) => (now === 'active' ? void check() : undefined))
    return () => sub.remove()
  }, [])
  const pct = s.at === 'downloading' ? Math.floor((s.done / s.total) * 100) : 0
  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 24 }}>
        <Mark size={72} />
        <T accessibilityRole="header" style={{ fontFamily: F.serif, fontSize: TYPE.heading.size, lineHeight: 32, textAlign: 'center' }}>{SETUP.title}</T>
        <T tone="soft" style={{ textAlign: 'center' }}>{SETUP.line}</T>
        {s.at === 'checking' || s.at === 'ready' ? <T v="small" tone="faint">{SETUP.checking}</T> : null}
        {s.at === 'none' ? <T v="small" tone="soft" style={{ textAlign: 'center' }}>{SETUP.none}</T> : null}
        {s.at === 'cannot' ? <T tone="soft" style={{ textAlign: 'center' }}>{s.why === 'memory' ? SETUP.memory : SETUP.space(gb(smallest().bytes + SPARE_BYTES))}</T> : null}
        {s.at === 'download' || s.at === 'failed' ? (
          <View style={{ alignSelf: 'stretch', gap: 16 }}>
            <T v="small" tone="soft" style={{ textAlign: 'center' }}>{SETUP.download(gb(s.model.bytes), s.model.name)}</T>
            {s.at === 'failed' ? <T v="small" tone="bad" style={{ textAlign: 'center' }}>{s.message}</T> : null}
            <Button label={s.at === 'failed' ? SETUP.failed : SETUP.start} onPress={() => void startDownload()} />
          </View>
        ) : null}
        {s.at === 'downloading' ? (
          <View style={{ alignSelf: 'stretch', gap: 16 }}>
            <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: pct }} style={{ height: 6, borderRadius: RADIUS.round, backgroundColor: c.mist, overflow: 'hidden' }}>
              <View style={{ width: `${pct}%`, height: '100%', backgroundColor: c.ink }} />
            </View>
            <T v="small" tone="soft" style={{ textAlign: 'center' }} accessibilityLiveRegion="polite">{SETUP.going(pct)}</T>
            <Button label={SETUP.pause} kind="quiet" size="md" onPress={pauseDownload} />
          </View>
        ) : null}
      </View>
    </Screen>
  )
}
