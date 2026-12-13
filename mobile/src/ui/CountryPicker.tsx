// Choosing the country a phone number is from: a button showing its flag, and a list to search by name, code or
// dialling code, as the web client's picker does (web/src/components/country-picker.tsx).
import { useMemo, useState } from 'react'
import { FlatList, Modal, Pressable, View } from 'react-native'
import { ChevronDown, Search, X } from 'lucide-react-native'
import { COUNTRIES } from '../lib/countries'
import { findCountries, flag } from '../lib/country-find'
import { useTheme } from '../theme'
import { Field, Round, Screen, T } from './kit'
import { RADIUS } from '@shared/tokens'

export function CountryPicker({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const { c } = useTheme()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const found = useMemo(() => findCountries(q), [q])
  const now = COUNTRIES.find((x) => x.code === value)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Country, ${now?.name ?? value}`}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({ height: 56, borderRadius: RADIUS.round, borderWidth: 1, borderColor: c.line, backgroundColor: c.surface, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, opacity: pressed ? 0.7 : 1 })}
      >
        <T style={{ fontSize: 22, lineHeight: 28 }}>{flag(value)}</T>
        <ChevronDown size={16} color={c.inkFaint} />
      </Pressable>
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)} statusBarTranslucent navigationBarTranslucent>
        <Screen>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 }}>
            <Round label="Close" onPress={() => setOpen(false)}>
              <X size={20} color={c.ink} />
            </Round>
            <View style={{ flex: 1 }}>
              <Field value={q} onChangeText={setQ} placeholder="Search countries" autoFocus autoCorrect={false} accessibilityLabel="Search countries" before={<Search size={18} color={c.inkFaint} />} />
            </View>
          </View>
          <FlatList
            data={found}
            keyExtractor={(x) => x.code}
            keyboardShouldPersistTaps="handled"
            initialNumToRender={20}
            renderItem={({ item }) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: item.code === value }}
                onPress={() => {
                  onChange(item.code)
                  setOpen(false)
                  setQ('')
                }}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, minHeight: 56, backgroundColor: pressed || item.code === value ? c.mist : 'transparent' })}
              >
                <T style={{ fontSize: 22, lineHeight: 28 }}>{flag(item.code)}</T>
                <T style={{ flex: 1 }} numberOfLines={1}>{item.name}</T>
                <T tone="faint">+{item.dial}</T>
              </Pressable>
            )}
            ListEmptyComponent={<T tone="soft" style={{ textAlign: 'center', padding: 32 }}>No country matches that.</T>}
          />
        </Screen>
      </Modal>
    </>
  )
}
