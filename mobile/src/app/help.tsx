// Help. Impulse answers questions about itself in the chat, which is the quickest help there is, and its terms
// and privacy policy are on its site. There is no separate help desk to point to, so none is named.
import { Linking, ScrollView, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronLeft, FileText, MessageCircle } from 'lucide-react-native'
import { SITE } from '@/lib/config'
import { Screen, T } from '@/ui/kit'
import { Card, Row, SheetTop } from '@/ui/rows'
import { useTheme } from '@/theme'

const PAGES = [
  { label: 'Terms of Service', path: '/terms' },
  { label: 'Privacy Policy', path: '/privacy' },
  { label: 'SMS Terms', path: '/sms-terms' },
  { label: 'Acceptable Use', path: '/acceptable-use' },
]

export default function Help() {
  const { c } = useTheme()
  return (
    <Screen edges={['top']}>
      <SheetTop title="Help" onClose={() => router.back()} back={<ChevronLeft size={22} color={c.ink} />} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 16 }}>
        <View style={{ paddingHorizontal: 8, gap: 8 }}>
          <T v="heading">Ask Impulse</T>
          <T tone="soft">The quickest help is in your chat. Ask Impulse what it can do, how something works, or what it knows about you, and it will tell you.</T>
        </View>
        <Card>
          <Row icon={<MessageCircle size={20} color={c.ink} />} label="Go to your chat" onPress={() => router.dismissTo('/')} />
        </Card>
        <Card>
          {PAGES.map((p) => (
            <Row key={p.path} icon={<FileText size={20} color={c.ink} />} label={p.label} onPress={() => void Linking.openURL(`${SITE}${p.path}`).catch(() => undefined)} />
          ))}
        </Card>
      </ScrollView>
    </Screen>
  )
}
