// This build is older than the server still serves. The one thing it can do is send the person to the new one.
import { Linking, View } from 'react-native'
import { Image } from 'expo-image'
import { Button, Screen, T } from '@/ui/kit'
import { useTheme } from '@/theme'

/** Impulse in Google Play: the store's own app when it is on the phone, else its page. */
const STORE = 'market://details?id=you.impulse.app'
const STORE_PAGE = 'https://play.google.com/store/apps/details?id=you.impulse.app'

export default function Update() {
  const { dark } = useTheme()
  return (
    <Screen>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, gap: 20 }}>
        <Image source={dark ? require('../../assets/brand/avatar-dark.png') : require('../../assets/brand/avatar-light.png')} style={{ width: 64, height: 64 }} />
        <T v="title" accessibilityRole="header" style={{ textAlign: 'center' }}>Update Impulse</T>
        <T tone="soft" style={{ textAlign: 'center' }}>This version of the app is no longer supported. Update it to carry on.</T>
      </View>
      <View style={{ paddingHorizontal: 24, paddingBottom: 24 }}>
        <Button label="Update" onPress={() => void Linking.openURL(STORE).catch(() => Linking.openURL(STORE_PAGE).catch(() => undefined))} />
      </View>
    </Screen>
  )
}
