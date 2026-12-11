// Choosing what to attach, and making it ready to go up, by the web chat's rules (shared/attach.ts): the phone's
// own camera for a photo, Android's photo picker for photos and videos, and the system's file picker for anything
// else. The two pickers ask for no permission. Only the camera does, at the tap.
import { Platform } from 'react-native'
import * as DocumentPicker from 'expo-document-picker'
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'
import { getThumbnailAsync } from 'expo-video-thumbnails'
import { fit, PHOTO_QUALITY, POSTER_EDGE, sentAsIs, THUMB_EDGE, THUMB_MAX_CHARS, THUMB_QUALITY } from '@shared/attach'
import { sizeOf } from './upload'

/** Something the person picked, as it is on the phone. A file from the file picker is sent as a document, whatever it is. */
export interface Picked { uri: string; name: string; mime: string; kind: 'photo' | 'video' | 'file'; size?: number; w?: number; h?: number; seconds?: number }

/** What goes up for one picked item: the file itself, and beside a video its first frame. */
export interface Ready { uri: string; name: string; mime: string; size?: number; w?: number; h?: number; thumb?: string; seconds?: number; doc?: true; poster?: { uri: string; name: string; mime: string } }

const nameOf = (uri: string, fallback: string) => decodeURIComponent(uri.split('/').pop() ?? '') || fallback

const ofAsset = (a: ImagePicker.ImagePickerAsset): Picked => {
  const video = a.type === 'video'
  const size = a.fileSize ?? sizeOf(a.uri)
  return {
    uri: a.uri,
    name: a.fileName ?? nameOf(a.uri, video ? 'video.mp4' : 'photo.jpg'),
    mime: a.mimeType ?? (video ? 'video/mp4' : 'image/jpeg'),
    kind: video ? 'video' : 'photo',
    ...(size ? { size } : {}),
    ...(a.width && a.height ? { w: a.width, h: a.height } : {}),
    ...(video && a.duration ? { seconds: Math.round(a.duration / 1000) } : {}),
  }
}

/** A photo from the phone's own camera. `refused` says whether the phone will ask again. */
export async function fromCamera(): Promise<{ picked: Picked[] } | { refused: 'ask' | 'settings' }> {
  const p = await ImagePicker.requestCameraPermissionsAsync()
  if (!p.granted) return { refused: p.canAskAgain ? 'ask' : 'settings' }
  const r = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 1, exif: false })
  return { picked: r.canceled ? [] : r.assets.map(ofAsset) }
}

/** Photos and videos from the phone's photo picker, at most `room` of them. */
export async function fromLibrary(room: number): Promise<Picked[]> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: Math.max(1, room), quality: 1, exif: false })
  return r.canceled ? [] : r.assets.map(ofAsset)
}

/** Files from the system's file picker. Each is copied where the app can read it. */
export async function fromFiles(): Promise<Picked[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true, type: '*/*' })
  if (r.canceled) return []
  return r.assets.map((a) => ({ uri: a.uri, name: a.name || nameOf(a.uri, 'file'), mime: a.mimeType || 'application/octet-stream', kind: 'file' as const, ...(typeof a.size === 'number' ? { size: a.size } : {}) }))
}

/**
 * What the camera took when Android ended the app behind it, which it may on a phone short of memory. Asked for
 * once when the conversation opens, so the shot is not lost.
 */
export async function lost(): Promise<Picked[]> {
  if (Platform.OS !== 'android') return []
  try {
    const r = await ImagePicker.getPendingResultAsync()
    return r && 'assets' in r && r.assets ? r.assets.map(ofAsset) : []
  } catch {
    return []
  }
}

/** The tiny preview a bubble shows blurred while the picture loads, as text small enough to travel with the message. */
async function tiny(uri: string, w: number, h: number): Promise<string | undefined> {
  try {
    const s = fit(w, h, THUMB_EDGE)
    const r = await manipulateAsync(uri, [{ resize: { width: s.w, height: s.h } }], { compress: THUMB_QUALITY, format: SaveFormat.JPEG, base64: true })
    const url = r.base64 ? `data:image/jpeg;base64,${r.base64}` : undefined
    return url && url.length < THUMB_MAX_CHARS ? url : undefined
  } catch {
    return undefined
  }
}

/**
 * One picked item made ready. A photo is always drawn again, smaller: that also leaves behind everything the camera
 * wrote into it, the place it was taken included. A video and a file go as they are.
 */
export async function ready(p: Picked): Promise<Ready> {
  const as: Ready = { uri: p.uri, name: p.name, mime: p.mime, ...(p.size ? { size: p.size } : {}) }
  if (p.kind === 'file') return { ...as, doc: true }
  if (p.kind === 'video') {
    const out: Ready = { ...as, ...(p.w && p.h ? { w: p.w, h: p.h } : {}), ...(p.seconds ? { seconds: p.seconds } : {}) }
    try {
      const frame = await getThumbnailAsync(p.uri, { time: 0, quality: 0.8 })
      const s = fit(frame.width, frame.height, POSTER_EDGE)
      const poster = await manipulateAsync(frame.uri, [{ resize: { width: s.w, height: s.h } }], { compress: 0.75, format: SaveFormat.JPEG })
      const thumb = await tiny(poster.uri, poster.width, poster.height)
      return { ...out, ...(out.w ? {} : { w: frame.width, h: frame.height }), ...(thumb ? { thumb } : {}), poster: { uri: poster.uri, name: 'poster.jpg', mime: 'image/jpeg' } }
    } catch {
      // A video the phone cannot open a frame of still goes, without its picture.
      return out
    }
  }
  if (sentAsIs(p.mime)) return { ...as, ...(p.w && p.h ? { w: p.w, h: p.h } : {}) }
  try {
    // With no size known the picture is still drawn again, at its own size, so nothing of the camera's stays in it.
    const s = p.w && p.h ? fit(p.w, p.h) : undefined
    const drawn = await manipulateAsync(p.uri, s ? [{ resize: { width: s.w, height: s.h } }] : [], { compress: PHOTO_QUALITY, format: SaveFormat.JPEG })
    const thumb = await tiny(drawn.uri, drawn.width, drawn.height)
    const size = sizeOf(drawn.uri)
    return { uri: drawn.uri, name: p.name.replace(/\.[a-z0-9]+$/i, '') + '.jpg', mime: 'image/jpeg', w: drawn.width, h: drawn.height, ...(size ? { size } : {}), ...(thumb ? { thumb } : {}) }
  } catch {
    return { ...as, ...(p.w && p.h ? { w: p.w, h: p.h } : {}) }
  }
}
