// The few parts every screen is made of, in Impulse's look: text in its sizes, a pill button, a rounded field, a
// round button that floats on the paper, and the screen itself. Kept small: a screen composes these.
import { forwardRef, type ReactNode } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View, type PressableProps, type TextInputInstance, type StyleProp, type TextInputProps, type TextProps, type TextStyle, type ViewStyle } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { F, ring, useTheme } from '../theme'

type Variant = 'title' | 'heading' | 'body' | 'medium' | 'small' | 'fine'
const SIZES: Record<Variant, TextStyle> = {
  title: { fontFamily: F.serif, fontSize: 30, lineHeight: 36 },
  heading: { fontFamily: F.serif, fontSize: 22, lineHeight: 28 },
  body: { fontFamily: F.sans, fontSize: 16, lineHeight: 23 },
  medium: { fontFamily: F.medium, fontSize: 16, lineHeight: 23 },
  small: { fontFamily: F.sans, fontSize: 14, lineHeight: 20 },
  fine: { fontFamily: F.sans, fontSize: 12, lineHeight: 18 },
}

/** Text in one of Impulse's sizes. `tone` picks how strongly it reads. */
export function T({ v = 'body', tone, style, ...rest }: TextProps & { v?: Variant; tone?: 'ink' | 'soft' | 'faint' | 'bad' | 'paper' }) {
  const { c } = useTheme()
  const color = tone === 'soft' ? c.inkSoft : tone === 'faint' ? c.inkFaint : tone === 'bad' ? c.bad : tone === 'paper' ? c.paper : c.ink
  return <Text {...rest} style={[SIZES[v], { color }, style]} />
}

export interface ButtonProps extends Omit<PressableProps, 'children' | 'style'> {
  label: string
  /** The words while it works ("Sending"). The button cannot be pressed then. */
  busy?: string | boolean
  kind?: 'ink' | 'outline' | 'quiet' | 'danger'
  size?: 'lg' | 'md' | 'sm'
  icon?: ReactNode
  style?: StyleProp<ViewStyle>
}

/** A pill button. Ink on paper by default. */
export function Button({ label, busy, kind = 'ink', size = 'lg', icon, disabled, style, ...rest }: ButtonProps) {
  const { c } = useTheme()
  const off = !!disabled || !!busy
  const height = size === 'lg' ? 52 : size === 'md' ? 44 : 36
  const bg = kind === 'ink' ? c.ink : kind === 'danger' ? c.danger : kind === 'quiet' ? c.mist : 'transparent'
  const fg = kind === 'ink' ? c.paper : kind === 'danger' ? '#ffffff' : c.ink
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: !!busy }}
      disabled={off}
      {...rest}
      style={({ pressed }) => [
        { height, borderRadius: height / 2, paddingHorizontal: size === 'sm' ? 14 : 22, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: bg, opacity: off ? 0.45 : pressed ? 0.85 : 1 },
        kind === 'outline' ? { borderWidth: 1, borderColor: c.line } : null,
        style,
      ]}
    >
      {busy === true ? <ActivityIndicator size="small" color={fg} /> : icon}
      <Text style={{ fontFamily: F.medium, fontSize: size === 'sm' ? 14 : 16, color: fg }}>{typeof busy === 'string' ? busy : label}</Text>
    </Pressable>
  )
}

/** A rounded field for one line of text. */
export const Field = forwardRef<TextInputInstance, TextInputProps & { invalid?: boolean; before?: ReactNode }>(function Field({ style, invalid, before, ...rest }, ref) {
  const { c } = useTheme()
  return (
    <View style={{ height: 56, borderRadius: 28, borderWidth: 1, borderColor: invalid ? c.bad : c.line, backgroundColor: c.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 10 }}>
      {before}
      <TextInput ref={ref} placeholderTextColor={c.inkFaint} selectionColor={c.ink} cursorColor={c.ink} {...rest} style={[{ flex: 1, fontFamily: F.sans, fontSize: 17, color: c.ink, paddingVertical: 0 }, style]} />
    </View>
  )
})

/** A round button that floats on the paper (close, back, the three over the chat). `label` is what a screen reader says. */
export function Round({ label, children, size = 44, style, ...rest }: Omit<PressableProps, 'children' | 'style'> & { label: string; children: ReactNode; size?: number; style?: StyleProp<ViewStyle> }) {
  const { c, dark } = useTheme()
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={6} {...rest} style={({ pressed }) => [{ width: size, height: size, borderRadius: size / 2, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 }, ring(c, dark), style]}>
      {children}
    </Pressable>
  )
}

/** A screen on the paper, clear of the status bar and the gesture bar. */
export function Screen({ children, style, edges = ['top', 'bottom'], pointerEvents }: { children: ReactNode; style?: StyleProp<ViewStyle>; edges?: Array<'top' | 'bottom'>; /** 'box-none' for one floating over a page, so its empty space lets touches through. */ pointerEvents?: 'box-none' }) {
  const { c } = useTheme()
  return (
    <SafeAreaView edges={edges} pointerEvents={pointerEvents} style={[{ flex: 1, backgroundColor: c.paper }, style]}>
      {children}
    </SafeAreaView>
  )
}

/** A line that says what went wrong, in the place the eye already is. Nothing when there is nothing to say. */
export function ErrorLine({ children }: { children?: string | undefined }) {
  if (!children) return null
  return (
    <T v="small" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
      {children}
    </T>
  )
}
