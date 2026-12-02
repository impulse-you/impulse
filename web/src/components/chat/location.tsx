// Location in Chat, as WhatsApp has it.
//
// Sending: a full-screen map with where you are as a blue dot and its accuracy ring. "Send your current
// location" sends that; moving the map puts a pin at its centre, shows that place's address, and "Send this
// location" sends it. (WhatsApp's live location, which keeps updating, is not here: a web app cannot report
// where you are once it is closed.)
//
// Looking at one: the map full screen with its pin, a card with the place's name and address, and a button
// that asks which maps app to open it in.
//
// The map is Leaflet (BSD licence), drawn from tiles our own server fetches and keeps (/api/chat/tile), so the
// phone never contacts the map provider. It is loaded only when one of these screens opens.
import { useEffect, useRef, useState } from 'react'
import type { Map as LMap, CircleMarker, Circle } from 'leaflet'
import { ArrowLeft, Copy, ExternalLink, LocateFixed, MapPin, Navigation, Share2, X } from 'lucide-react'
import { api } from '@/lib/api'
import { Sheet } from '@/components/chat/sheet'
import { toast } from '@/components/ui/toast'
import { hapticTap } from '@/lib/haptics'
import { useBackClose } from '@/lib/back'
import { cn } from '@/lib/utils'

export interface Place { lat: number; lon: number; label?: string; address?: string }

const CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors'

/** A Leaflet map in `el`, drawn from our own tiles. */
async function makeMap(el: HTMLElement, at: [number, number], zoom: number): Promise<{ L: typeof import('leaflet'); map: LMap }> {
  const L = (await import('leaflet')).default
  await import('leaflet/dist/leaflet.css')
  const map = L.map(el, { center: at, zoom, zoomControl: false, attributionControl: true, minZoom: 3, maxZoom: 18 })
  map.attributionControl.setPrefix(false)
  L.tileLayer('/api/chat/tile/{z}/{x}/{y}', { attribution: CREDIT, maxZoom: 18, minZoom: 3, tileSize: 256, keepBuffer: 1 }).addTo(map)
  return { L, map }
}

/** How far apart two points are, in metres. */
export function metres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000
  const p = Math.PI / 180
  const x = (b.lon - a.lon) * p * Math.cos(((a.lat + b.lat) / 2) * p)
  const y = (b.lat - a.lat) * p
  return Math.hypot(x, y) * R
}

/** The links that hand a place to a maps app. Each is an ordinary web address: the phone opens the app when it is there, and a web map when it is not. */
export function mapApps(p: Place, ios: boolean): Array<{ name: string; url: string }> {
  const q = encodeURIComponent(p.label ?? `${p.lat},${p.lon}`)
  const ll = `${p.lat},${p.lon}`
  return [
    ...(ios ? [{ name: 'Apple Maps', url: `https://maps.apple.com/?ll=${ll}&q=${q}` }] : []),
    { name: 'Google Maps', url: `https://www.google.com/maps/search/?api=1&query=${ll}` },
    { name: 'Waze', url: `https://waze.com/ul?ll=${ll}&navigate=yes` },
  ]
}

const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)

/** "Open in…": which maps app, as WhatsApp asks. */
export function OpenWith({ place, onClose }: { place: Place; onClose: () => void }) {
  const row = 'flex w-full items-center gap-4 px-5 py-3.5 text-left text-[16px] active:bg-black/5'
  const words = [place.label, place.address].filter(Boolean).join(', ') || `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`
  return (
    <Sheet title="Open in" onClose={onClose}>
      {mapApps(place, isIos()).map((a) => (
        <a key={a.name} href={a.url} target="_blank" rel="noopener noreferrer" onClick={onClose} className={row}>
          <Navigation className="size-5 text-[#54656f]" aria-hidden /> <span className="flex-1">{a.name}</span> <ExternalLink className="size-4 text-[#8696a0]" aria-hidden />
        </a>
      ))}
      <button type="button" className={row} onClick={() => void navigator.clipboard?.writeText(words).then(() => toast('Copied')).finally(onClose)}>
        <Copy className="size-5 text-[#54656f]" aria-hidden /> {place.address || place.label ? 'Copy address' : 'Copy coordinates'}
      </button>
    </Sheet>
  )
}

/** The screen that sends a location. */
export function LocationPicker({ onSend, onClose }: { onSend: (p: Place) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const mapRef = useRef<{ L: typeof import('leaflet'); map: LMap; dot?: CircleMarker; ring?: Circle } | undefined>(undefined)
  const [here, setHere] = useState<{ lat: number; lon: number; accuracy: number }>()
  const [denied, setDenied] = useState<string>()
  const [centre, setCentre] = useState<{ lat: number; lon: number }>()
  const [place, setPlace] = useState<{ label: string; address: string; for: string }>()
  const hereRef = useRef(here)
  hereRef.current = here
  useBackClose(true, onClose)

  useEffect(() => {
    let dead = false
    let watch: number | undefined
    void (async () => {
      if (!box.current) return
      // A whole-country view until the phone says where it is.
      const m: NonNullable<typeof mapRef.current> = await makeMap(box.current, [20.5937, 78.9629], 4)
      if (dead) return void m.map.remove()
      mapRef.current = m
      m.map.on('moveend', () => {
        const c = m.map.getCenter()
        setCentre({ lat: c.lat, lon: c.lng })
      })
      if (!navigator.geolocation) return setDenied("This device can't tell where it is. Move the map to the place you want to send.")
      let first = true
      watch = navigator.geolocation.watchPosition(
        (pos) => {
          const h = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: Math.round(pos.coords.accuracy) }
          setHere(h)
          const at: [number, number] = [h.lat, h.lon]
          if (!m.dot) {
            m.ring = m.L.circle(at, { radius: h.accuracy, color: '#1a73e8', weight: 1, fillColor: '#1a73e8', fillOpacity: 0.12, interactive: false }).addTo(m.map)
            m.dot = m.L.circleMarker(at, { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(m.map)
          } else {
            m.dot.setLatLng(at)
            m.ring?.setLatLng(at).setRadius(h.accuracy)
          }
          if (first) {
            first = false
            m.map.setView(at, 16, { animate: false })
          }
        },
        (err) => setDenied(err.code === err.PERMISSION_DENIED ? 'Location is off for Impulse. Allow it in your phone’s settings, or move the map to the place you want to send.' : 'Finding where you are is taking a while. You can move the map to the place you want to send.'),
        { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
      )
    })()
    return () => {
      dead = true
      if (watch !== undefined) navigator.geolocation.clearWatch(watch)
      mapRef.current?.map.remove()
      mapRef.current = undefined
    }
  }, [])

  // The pin shows once the map's centre is somewhere other than where the person is.
  const moved = !!centre && (!here || metres(centre, here) > 25)
  // Its address is asked for only once the map has stopped moving.
  useEffect(() => {
    if (!centre || !moved) return
    const key = `${centre.lat.toFixed(4)},${centre.lon.toFixed(4)}`
    if (place?.for === key) return
    const t = window.setTimeout(() => {
      void api<{ label: string; address: string }>(`/chat/place?lat=${centre.lat.toFixed(5)}&lon=${centre.lon.toFixed(5)}`)
        .then((r) => setPlace({ ...r, for: key }))
        .catch(() => setPlace({ label: '', address: '', for: key }))
    }, 700)
    return () => window.clearTimeout(t)
  }, [centre, moved]) // eslint-disable-line react-hooks/exhaustive-deps
  const known = centre && place?.for === `${centre.lat.toFixed(4)},${centre.lon.toFixed(4)}` ? place : undefined

  const recentre = () => {
    const h = hereRef.current
    if (h) mapRef.current?.map.setView([h.lat, h.lon], 16, { animate: true })
  }
  const round = (n: number) => Number(n.toFixed(6))
  const row = 'flex w-full items-center gap-3.5 px-4 py-3 text-left active:bg-black/5 disabled:opacity-50'
  return (
    <div role="dialog" aria-modal="true" aria-label="Send location" className="wa fixed inset-0 z-[60] flex flex-col bg-white text-[#111b21]">
      <div className="flex items-center gap-2 px-2 pb-2 pt-[max(0.5rem,var(--status-clear))]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full active:bg-black/5" aria-label="Cancel">
          <X className="size-6" />
        </button>
        <h2 className="flex-1 text-center text-[17px] font-semibold">Send location</h2>
        <span className="size-10" />
      </div>
      <div className="relative min-h-0 flex-1 bg-[#e8eadf]">
        <div ref={box} className="absolute inset-0 z-0" />
        {/* The pin sits over the middle of the map: the map moves under it. */}
        {moved ? <MapPin className="pointer-events-none absolute left-1/2 top-1/2 z-[500] size-10 -translate-x-1/2 -translate-y-full fill-[#ea4335] text-[#a5281d] drop-shadow-md" aria-hidden /> : null}
        {here ? (
          <button type="button" onClick={recentre} className="absolute bottom-4 right-3 z-[500] flex size-11 items-center justify-center rounded-full bg-white text-[#1a73e8] shadow-md" aria-label="Back to where I am">
            <LocateFixed className="size-5" />
          </button>
        ) : null}
      </div>
      <div className="pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <button
          ref={hapticTap}
          type="button"
          disabled={!here}
          onClick={() => here && onSend({ lat: round(here.lat), lon: round(here.lon) })}
          className={row}
        >
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--wa-green)] text-white">
            <LocateFixed className="size-5" aria-hidden />
          </span>
          <span className="min-w-0">
            <span className="block text-[16px]">Send your current location</span>
            <span className="block text-[13.5px] text-[#667781]">{here ? `Accurate to ${here.accuracy} ${here.accuracy === 1 ? 'metre' : 'metres'}` : (denied ?? 'Finding where you are…')}</span>
          </span>
        </button>
        {moved && centre ? (
          <button ref={hapticTap} type="button" onClick={() => onSend({ lat: round(centre.lat), lon: round(centre.lon), ...(known?.label ? { label: known.label } : {}), ...(known?.address ? { address: known.address } : {}) })} className={cn(row, 'border-t border-[#e9edef]')}>
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#ea4335] text-white">
              <MapPin className="size-5" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[16px]">Send this location{known?.label ? `: ${known.label}` : ''}</span>
              <span className="block truncate text-[13.5px] text-[#667781]">{known ? known.address || `${centre.lat.toFixed(5)}, ${centre.lon.toFixed(5)}` : 'Looking up the address…'}</span>
            </span>
          </button>
        ) : (
          <p className="border-t border-[#e9edef] px-4 py-2.5 text-[13.5px] text-[#667781]">Move the map to send a different place.</p>
        )}
      </div>
    </div>
  )
}

/** A shared location, full screen: the map with its pin, a card with the place, and "Open in…". */
export function LocationView({ place, who, when, onClose }: { place: Place; who: string; when: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [asking, setAsking] = useState(false)
  useBackClose(true, onClose)
  useEffect(() => {
    let dead = false
    let map: LMap | undefined
    void (async () => {
      if (!box.current) return
      const m = await makeMap(box.current, [place.lat, place.lon], 16)
      if (dead) return void m.map.remove()
      map = m.map
      const pin = m.L.divIcon({ className: '', iconSize: [36, 36], iconAnchor: [18, 36], html: '<svg viewBox="0 0 24 24" width="36" height="36" fill="#ea4335" stroke="#a5281d" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3" fill="#fff" stroke="#a5281d"/></svg>' })
      m.L.marker([place.lat, place.lon], { icon: pin, interactive: false }).addTo(m.map)
    })()
    return () => {
      dead = true
      map?.remove()
    }
  }, [place.lat, place.lon])
  const share = () => void navigator.share?.({ title: place.label ?? 'Location', url: mapApps(place, false)[0]!.url }).catch(() => {})
  return (
    <div role="dialog" aria-modal="true" aria-label="Location" className="wa fixed inset-0 z-[60] flex flex-col bg-white text-[#111b21]">
      <div className="flex items-center gap-2 px-2 pb-2 pt-[max(0.5rem,var(--status-clear))]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full active:bg-black/5" aria-label="Back">
          <ArrowLeft className="size-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-semibold">{who}</div>
          <div className="text-[12.5px] text-[#667781]">{when}</div>
        </div>
        {typeof navigator.share === 'function' ? (
          <button type="button" onClick={share} className="flex size-10 items-center justify-center rounded-full active:bg-black/5" aria-label="Share location">
            <Share2 className="size-5" />
          </button>
        ) : null}
      </div>
      <div className="relative min-h-0 flex-1 bg-[#e8eadf]">
        <div ref={box} className="absolute inset-0 z-0" />
      </div>
      <div className="px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        <div className="text-[17px] font-medium">{place.label ?? 'Location'}</div>
        <div className="text-[14px] text-[#667781]">{place.address ?? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`}</div>
        <button type="button" onClick={() => setAsking(true)} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--wa-green)] text-[16px] font-medium text-white active:opacity-80">
          <Navigation className="size-[18px]" aria-hidden /> Open in Maps
        </button>
      </div>
      {asking ? <OpenWith place={place} onClose={() => setAsking(false)} /> : null}
    </div>
  )
}
