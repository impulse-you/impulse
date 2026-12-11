// One person in a list (a trusted person, a contact): a circle with their letters, their name over their number,
// and what can be done at the right.
import { View } from 'react-native'
import { formatPhone } from '@shared/phone'
import { initials } from '../lib/phonebook-rules'
import { F, useTheme } from '../theme'
import { Button, T } from './kit'

export function Person({ name, phone, children }: { name: string; phone: string; children?: React.ReactNode }) {
  const { c } = useTheme()
  const listedByNumber = name === phone
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 66, paddingHorizontal: 18, paddingVertical: 10 }}>
      <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: c.mist, alignItems: 'center', justifyContent: 'center' }}>
        <T v="small" tone="soft" style={{ fontFamily: F.medium }}>{initials(name)}</T>
      </View>
      <View style={{ flex: 1 }}>
        <T numberOfLines={1}>{listedByNumber ? formatPhone(phone) : name}</T>
        {listedByNumber ? null : <T v="small" tone="soft" numberOfLines={1}>{formatPhone(phone)}</T>}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>{children}</View>
    </View>
  )
}

/** The small pill at the right of a row. */
export function Small({ label, onPress, busy, strong }: { label: string; onPress: () => void; busy?: boolean; strong?: boolean }) {
  return <Button label={label} size="sm" kind={strong ? 'ink' : 'outline'} busy={busy ?? false} onPress={onPress} />
}
