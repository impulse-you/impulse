// About you: the name Impulse calls them by, and the number and email trusted people's Impulses are told. There is no
// account: these are kept on this phone, typed here or taken from their own contact card in one tap (neither phone
// tells an app its owner's details). Erasing everything is here too.
import { useState } from 'react'
import { ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronLeft, IdCard } from 'lucide-react-native'
import { Contact, requestPermissionsAsync } from 'expo-contacts'
import { api, reason } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Confirm } from '@/ui/Confirm'
import { Button, ErrorLine, Field, Screen, T } from '@/ui/kit'
import { Card, Heading, Row, SheetTop } from '@/ui/rows'
import { F, useTheme } from '@/theme'

export default function Account() {
  const { c } = useTheme()
  const session = useSession()
  const u = session.me?.user
  const [name, setName] = useState(u?.name ?? '')
  const [phone, setPhone] = useState(u?.phone ?? '')
  const [email, setEmail] = useState(u?.email ?? '')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string>()
  const [erasing, setErasing] = useState(false)
  if (!u) return null
  const changed = name.trim() !== (u.name ?? '') || phone.trim() !== (u.phone ?? '') || email.trim() !== (u.email ?? '')
  const save = async () => {
    setBusy(true)
    setError(undefined)
    try {
      await api('/me', { name: name.trim(), phone: phone.trim(), email: email.trim() })
      await session.refresh()
      setSaved(true)
    } catch (e) {
      setError(reason(e))
    } finally {
      setBusy(false)
    }
  }
  const fromCard = async () => {
    try {
      // Android hands back the card that was picked, but reading what is on it needs leave to read contacts.
      const p = await requestPermissionsAsync()
      if (!p.granted) return setError('Impulse needs to see your contacts to read your card. You can type these instead.')
      const card = await Contact.presentPicker()
      if (!card) return
      const [full, phones, emails] = await Promise.all([card.getFullName(), card.getPhones(), card.getEmails()])
      if (full) setName(full)
      if (phones[0]?.number) setPhone(phones[0].number)
      if (emails[0]?.address) setEmail(emails[0].address)
      setSaved(false)
    } catch {
      setError('Your contacts could not be opened. You can type these instead.')
    }
  }
  const field = (label: string, value: string, set: (v: string) => void, extra: Partial<React.ComponentProps<typeof Field>> = {}) => (
    <View style={{ gap: 8 }}>
      <T v="small" style={{ fontFamily: F.medium }}>{label}</T>
      <Field value={value} onChangeText={(v) => (set(v), setSaved(false))} accessibilityLabel={label} {...extra} />
    </View>
  )
  return (
    <Screen edges={['top']}>
      <SheetTop title="About you" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <Card>
          <Row icon={<IdCard size={20} color={c.ink} />} label="Fill in from my contact card" sub="Pick yourself in your contacts." onPress={() => void fromCard()} />
        </Card>
        <View style={{ gap: 16, paddingHorizontal: 4 }}>
          {field('Name', name, setName, { autoCapitalize: 'words', autoComplete: 'name' })}
          {field('Phone', phone, setPhone, { keyboardType: 'phone-pad', autoComplete: 'tel' })}
          {field('Email', email, setEmail, { keyboardType: 'email-address', autoCapitalize: 'none', autoComplete: 'email' })}
          <T v="fine" tone="faint">Kept on this phone. Trusted people’s Impulses are told your name, number and email when you connect.</T>
          <ErrorLine>{error}</ErrorLine>
          {changed ? <Button label="Save" size="md" busy={busy} onPress={() => void save()} /> : saved ? <T v="small" tone="soft" accessibilityLiveRegion="polite">Saved</T> : null}
        </View>
        <Card>
          <Row label="Time zone" value={u.timeZone} />
        </Card>
        <Heading>Erase</Heading>
        <Card>
          <Row label="Erase everything" sub="Everything Impulse keeps on this phone, and its model." danger onPress={() => setErasing(true)} />
        </Card>
      </ScrollView>
      <Confirm
        open={erasing}
        title="Erase everything?"
        text="Your conversations, memory, reminders, tasks, trusted people and connected accounts are erased from this phone. Save a copy first to keep your conversations, memory, reminders and tasks. This cannot be undone."
        action="Erase everything"
        typed="ERASE"
        danger
        onClose={() => setErasing(false)}
        onConfirm={async () => {
          await session.signOut()
          router.dismissTo('/')
        }}
      />
    </Screen>
  )
}
