// A message's words as Impulse writes them: *bold*, _italic_, ~strike~ and `code`, links that can be tapped, and
// lists with their numbers or bullets hanging, so a wrapped line lines up under the words. The rules are the web
// client's, read from the same file (shared/chat.ts): what is bold there is bold here.
import { Text, View, type TextStyle } from 'react-native'
import { blocksOf, href, linkify, styled } from '@shared/chat'
import { F } from '../theme'

export function Rich({ text, color, linkColor, size = 16, onLink }: { text: string; color: string; linkColor: string; size?: number; onLink: (url: string) => void }) {
  const base: TextStyle = { fontFamily: F.sans, fontSize: size, lineHeight: Math.round(size * 1.42), color }
  const line = (t: string, key: string) => (
    <Text key={key} style={base}>
      {linkify(t).map((piece, i) =>
        'link' in piece ? (
          <Text key={i} accessibilityRole="link" style={{ color: linkColor, textDecorationLine: 'underline' }} onPress={() => onLink(href(piece.link))}>
            {piece.link}
          </Text>
        ) : (
          styled(piece.text).map((s, j) => (
            <Text key={`${i}.${j}`} style={[s.b ? { fontFamily: F.semi } : null, s.i ? { fontStyle: 'italic' } : null, s.s ? { textDecorationLine: 'line-through' } : null, s.code ? { fontFamily: 'monospace', fontSize: size - 1 } : null]}>
              {s.text}
            </Text>
          ))
        ),
      )}
    </Text>
  )
  const blocks = blocksOf(text)
  if (blocks.length === 1 && !('marker' in blocks[0]!)) return line(blocks[0]!.text, 'only')
  return (
    <View style={{ gap: 4 }}>
      {blocks.map((b, i) =>
        'marker' in b ? (
          <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
            <Text style={[base, { minWidth: 14 }]}>{b.marker}</Text>
            <View style={{ flex: 1 }}>{line(b.text, `b${i}`)}</View>
          </View>
        ) : (
          line(b.text, `t${i}`)
        ),
      )}
    </View>
  )
}
