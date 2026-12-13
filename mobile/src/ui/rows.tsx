// The parts a list of settings is made of: a white card with a hairline ring, rows inside it with an icon, a
// label, a value and a chevron, a switch, and the bar at the top of a screen that slides over the chat.
import { Children, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { ChevronRight, X } from 'lucide-react-native'
import { F, ring, useTheme } from '../theme'
import { Round, T } from './kit'
import { RADIUS } from '@shared/tokens'

/** A card holding rows, with a hairline between them. */
export function Card({ children }: { children: ReactNode }) {
  const { c, dark } = useTheme()
  const rows = Children.toArray(children).filter(Boolean)
  return (
    <View style={[{ borderRadius: RADIUS.surface, backgroundColor: c.surface, overflow: 'hidden' }, ring(c, dark)]}>
      {rows.map((r, i) => (
        <View key={i}>
          {i ? <View style={{ height: 1, backgroundColor: c.line, marginLeft: 56, marginRight: 16, opacity: 0.7 }} /> : null}
          {r}
        </View>
      ))}
    </View>
  )
}

export interface RowProps {
  icon?: ReactNode
  label: string
  /** A second line under the label (a file's date). */
  sub?: string | undefined
  /** What sits at the right before the chevron (a number, a count). */
  value?: string | undefined
  /** What sits at the right in place of the chevron (a switch). */
  right?: ReactNode
  /** Red: an action that ends something (Sign out). */
  danger?: boolean
  onPress?: (() => void) | undefined
  disabled?: boolean
}

export function Row({ icon, label, sub, value, right, danger, onPress, disabled }: RowProps) {
  const { c } = useTheme()
  const inside = (
    <>
      {icon ? <View style={{ width: 24, alignItems: 'center' }}>{icon}</View> : null}
      <View style={{ flex: 1 }}>
        <T style={danger ? { color: c.bad } : undefined} numberOfLines={sub ? 2 : 1}>{label}</T>
        {sub ? <T v="small" tone="soft">{sub}</T> : null}
      </View>
      {value ? <T tone="soft" numberOfLines={1} style={{ maxWidth: 180 }}>{value}</T> : null}
      {right ?? (onPress && !danger ? <ChevronRight size={18} color={c.inkFaint} /> : null)}
    </>
  )
  const box = { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 12 } as const
  // A row that does nothing itself is not a button: one holding a switch would otherwise read as a disabled
  // button, and hide the switch inside it from a screen reader.
  if (!onPress) return <View style={[box, { opacity: disabled ? 0.5 : 1 }]}>{inside}</View>
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [box, { opacity: disabled ? 0.5 : pressed ? 0.6 : 1 }]}>
      {inside}
    </Pressable>
  )
}

/** A switch's track and knob: the knob sits in the middle of the track, the same gap all round. */
const TRACK = 28
const KNOB = 22

/** A switch in Impulse's look: a pill that is the ink when on, with a knob the colour of the paper. */
export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  const { c } = useTheme()
  return (
    <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: on, disabled: !!disabled }} aria-checked={on} disabled={disabled} onPress={() => onChange(!on)} hitSlop={10} style={{ width: 46, height: TRACK, borderRadius: RADIUS.round, padding: (TRACK - KNOB) / 2, backgroundColor: on ? c.on : c.field, opacity: disabled ? 0.5 : 1, alignItems: on ? 'flex-end' : 'flex-start' }}>
      <View style={{ width: KNOB, height: KNOB, borderRadius: RADIUS.round, backgroundColor: c.paper }} />
    </Pressable>
  )
}

/** The top of a screen that sits over the chat: a round close button, a title in the middle, and room for one more. */
export function SheetTop({ title, onClose, right, back }: { title?: string; onClose: () => void; right?: ReactNode; back?: ReactNode }) {
  const { c } = useTheme()
  return (
    // Its empty space lets touches through: floating over a page (Settings), it covered the top of what lay beneath.
    <View pointerEvents="box-none" style={{ height: 64, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 }}>
      <Round label={back ? 'Back' : 'Close'} onPress={onClose}>
        {back ?? <X size={20} color={c.ink} />}
      </Round>
      {title ? <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: 17 }}>{title}</T> : null}
      <View style={{ width: 44 }}>{right}</View>
    </View>
  )
}

/** The name over a group of cards ("Files"). */
export function Heading({ children }: { children: string }) {
  return <T accessibilityRole="header" style={{ fontFamily: F.semi, fontSize: 17, marginTop: 8, marginLeft: 8 }}>{children}</T>
}
