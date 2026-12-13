// Location in Chat, as WhatsApp has it.
//
// Sending: WhatsApp's Send location card (see LocationPicker): the map with where you are, nearby places by
// name, a search, and a pin to drop anywhere. (WhatsApp's live location, which keeps updating, is not here: a
// web app cannot report where you are once it is closed.)
//
// Looking at one: the map full screen with its pin, a card with the place's name and address, and a button
// that asks which maps app to open it in.
//
// The map is Leaflet (BSD licence), drawn from tiles our own server fetches and keeps (/api/chat/tile), so the
// phone never contacts the map provider. It is loaded only when one of these screens opens.
import { LIGHT } from '../../../../shared/tokens.ts'
import { useEffect, useRef, useState } from 'react'
import type { Map as LMap, CircleMarker, Circle } from 'leaflet'
import { ArrowLeft, Building2, Coffee, Copy, Cross, ExternalLink, MapPin, Navigation, RotateCw, Search, Share2, Store, TrainFront, X } from 'lucide-react'
import { gesture } from '@/lib/gesture'
import { api } from '@/lib/api'
import { Sheet } from '@/components/chat/sheet'
import { toast } from '@/components/ui/toast'
import { hapticTap } from '@/lib/haptics'
import { useBackClose } from '@/lib/back'
import { habits } from '@/lib/habits'
import { cn } from '@/lib/utils'
import { mapApps, metres, type Place } from '@/lib/map'

/**
 * The map's own marks. A map is drawn light in either theme, so its marks keep fixed colours: where you are in
 * Impulse's ink on a white edge, and a dropped pin in the red people know from maps.
 */
const MAP = { here: LIGHT.ink, edge: '#ffffff', pin: '#d93025', pinEdge: '#a5281d' }

export type { Place }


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

/** "Open in…": which maps app, as WhatsApp asks. */
export function OpenWith({ place, onClose }: { place: Place; onClose: () => void }) {
  const row = 'flex w-full items-center gap-4 px-5 py-3.5 text-left text-body/[inherit] active:bg-[var(--chat-press)]'
  const words = [place.label, place.address].filter(Boolean).join(', ') || `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`
  return (
    <Sheet title="Open in" onClose={onClose}>
      {mapApps(place, habits() === 'ios').map((a) => (
        <a key={a.name} href={a.url} target="_blank" rel="noopener noreferrer" onClick={onClose} className={row}>
          <Navigation className="size-5 text-[var(--chat-ink-soft)]" aria-hidden /> <span className="flex-1">{a.name}</span> <ExternalLink className="size-4 text-[var(--chat-meta)]" aria-hidden />
        </a>
      ))}
      <button type="button" className={row} onClick={() => void navigator.clipboard?.writeText(words).then(() => toast('Copied')).finally(onClose)}>
        <Copy className="size-5 text-[var(--chat-ink-soft)]" aria-hidden /> {place.address || place.label ? 'Copy address' : 'Copy coordinates'}
      </button>
    </Sheet>
  )
}

/** A place near the person, from /api/chat/places. */
interface Near { lat: number; lon: number; label: string; address: string; kind: string; metres?: number }

/** WhatsApp's small grey icon beside a nearby place: a few kinds told apart, the rest a pin. */
function KindIcon({ kind }: { kind: string }) {
  const I = /cafe|restaurant|fast_food|bar|pub|food|bakery/.test(kind) ? Coffee : /station|subway|bus|train|halt|tram/.test(kind) ? TrainFront : /shop|mall|supermarket|clothes|cosmetics|beauty|market|convenience|retail/.test(kind) ? Store : /apartment|residential|house|building|commercial/.test(kind) ? Building2 : /hospital|clinic|pharmacy|doctor|laboratory|dentist|healthcare/.test(kind) ? Cross : MapPin
  return <I className="size-5 shrink-0 text-[var(--chat-meta)]" strokeWidth={1.75} aria-hidden />
}

/**
 * The screen that sends a location, as WhatsApp shows it on an iPhone: a card rising over the chat with ✕,
 * "Send location" and ↻ (find me again); a search field; the map with the person's place as a green dot; and
 * under it a panel of "Nearby places" whose first row sends the current location. Moving the map puts a green
 * pin at its centre with a callout ("Send this location" and its address); the list then shows what is near the
 * pin. A drag on the panel's grabber makes it taller or shorter. Typing in the search field lists matching
 * places near by; a tap on one moves the map there, ready to send.
 */
export function LocationPicker({ onSend, onClose }: { onSend: (p: Place) => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const grab = useRef<HTMLDivElement>(null)
  const mapRef = useRef<{ L: typeof import('leaflet'); map: LMap; dot?: CircleMarker; ring?: Circle } | undefined>(undefined)
  const [here, setHere] = useState<{ lat: number; lon: number; accuracy: number }>()
  const [denied, setDenied] = useState<string>()
  const [centre, setCentre] = useState<{ lat: number; lon: number }>()
  const [moving, setMoving] = useState(false)
  const [place, setPlace] = useState<{ label: string; address: string; for: string }>()
  const [named, setNamed] = useState<{ label: string; address: string; lat: number; lon: number }>()
  const [tall, setTall] = useState(false)
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [near, setNear] = useState<{ for: string; list: Near[] }>()
  const [found, setFound] = useState<{ for: string; list: Near[] }>()
  const hereRef = useRef(here)
  hereRef.current = here
  const watch = useRef<number | undefined>(undefined)
  useBackClose(true, onClose)

  const follow = (first: { v: boolean }) => {
    const m = mapRef.current
    if (!m || !navigator.geolocation) return setDenied("This device can't tell where it is. Move the map to the place you want to send.")
    if (watch.current !== undefined) navigator.geolocation.clearWatch(watch.current)
    watch.current = navigator.geolocation.watchPosition(
      (pos) => {
        const h = { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: Math.max(1, Math.round(pos.coords.accuracy)) }
        setHere(h)
        setDenied(undefined)
        const at: [number, number] = [h.lat, h.lon]
        if (!m.dot) {
          m.ring = m.L.circle(at, { radius: h.accuracy, color: MAP.here, weight: 0, fillColor: MAP.here, fillOpacity: 0.12, interactive: false }).addTo(m.map)
          m.dot = m.L.circleMarker(at, { radius: 8, color: MAP.edge, weight: 3, fillColor: MAP.here, fillOpacity: 1, interactive: false }).addTo(m.map)
        } else {
          m.dot.setLatLng(at)
          m.ring?.setLatLng(at).setRadius(h.accuracy)
        }
        if (first.v) {
          first.v = false
          m.map.setView(at, 17, { animate: false })
        }
      },
      (err) => setDenied(err.code === err.PERMISSION_DENIED ? 'Location is off for Impulse. Allow it in your phone’s settings, or move the map to the place you want to send.' : 'Finding where you are is taking a while. You can move the map to the place you want to send.'),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
    )
  }

  useEffect(() => {
    let dead = false
    void (async () => {
      if (!box.current) return
      // A whole-country view until the phone says where it is.
      const m: NonNullable<typeof mapRef.current> = await makeMap(box.current, [20.5937, 78.9629], 4)
      if (dead) return void m.map.remove()
      mapRef.current = m
      m.map.on('movestart', () => setMoving(true))
      m.map.on('moveend', () => {
        setMoving(false)
        const c = m.map.getCenter()
        setCentre({ lat: c.lat, lon: c.lng })
      })
      follow({ v: true })
    })()
    return () => {
      dead = true
      if (watch.current !== undefined) navigator.geolocation.clearWatch(watch.current)
      mapRef.current?.map.remove()
      mapRef.current = undefined
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // The map fills what the panel leaves; it is told when that changes.
  useEffect(() => {
    const t = window.setTimeout(() => mapRef.current?.map.invalidateSize({ pan: false }), 320)
    return () => window.clearTimeout(t)
  }, [tall, searching])

  // A drag on the grabber: up makes the panel taller, down shorter (lib/gesture.ts).
  useEffect(() => {
    const el = grab.current
    if (!el) return
    return gesture(el, { axis: 'y', edge: 0, onEnd: (d) => (d.dy < -20 ? setTall(true) : d.dy > 20 ? setTall(false) : undefined) })
  }, [])

  // The pin shows once the map's centre is somewhere other than where the person is.
  const moved = !!centre && (!here || metres(centre, here) > 25)
  const keyOf = (p: { lat: number; lon: number }) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`
  // The pin's address is asked for only once the map has stopped moving.
  useEffect(() => {
    if (!centre || !moved || moving) return
    if (named && keyOf(named) === keyOf(centre)) return
    const key = keyOf(centre)
    if (place?.for === key) return
    const t = window.setTimeout(() => {
      void api<{ label: string; address: string }>(`/chat/place?lat=${centre.lat.toFixed(5)}&lon=${centre.lon.toFixed(5)}`)
        .then((r) => setPlace({ ...r, for: key }))
        .catch(() => setPlace({ label: '', address: '', for: key }))
    }, 600)
    return () => window.clearTimeout(t)
  }, [centre, moved, moving]) // eslint-disable-line react-hooks/exhaustive-deps
  const pinName = centre && named && keyOf(named) === keyOf(centre) ? named : centre && place?.for === keyOf(centre) ? place : undefined

  // What is around the pin, or around the person: asked once the map is still, kept per spot.
  const point = moved ? centre : here
  useEffect(() => {
    if (!point || moving) return
    const key = `${point.lat.toFixed(3)},${point.lon.toFixed(3)}`
    if (near?.for === key) return
    const t = window.setTimeout(() => {
      void api<{ places: Near[] }>(`/chat/places?lat=${point.lat.toFixed(5)}&lon=${point.lon.toFixed(5)}`)
        .then((r) => setNear({ for: key, list: r.places }))
        .catch(() => setNear({ for: key, list: [] }))
    }, 500)
    return () => window.clearTimeout(t)
  }, [point?.lat, point?.lon, moving]) // eslint-disable-line react-hooks/exhaustive-deps

  // A search: asked once typing has paused, near the pin or the person.
  const words = query.trim()
  useEffect(() => {
    if (words.length < 3) return
    const at = point ?? { lat: 20.5937, lon: 78.9629 }
    const t = window.setTimeout(() => {
      void api<{ places: Near[] }>(`/chat/places?lat=${at.lat.toFixed(4)}&lon=${at.lon.toFixed(4)}&q=${encodeURIComponent(words)}`)
        .then((r) => setFound({ for: words, list: r.places }))
        .catch(() => setFound({ for: words, list: [] }))
    }, 500)
    return () => window.clearTimeout(t)
  }, [words]) // eslint-disable-line react-hooks/exhaustive-deps

  const round = (n: number) => Number(n.toFixed(6))
  const sendPin = () => centre && onSend({ lat: round(centre.lat), lon: round(centre.lon), ...(pinName?.label ? { label: pinName.label } : {}), ...(pinName?.address ? { address: pinName.address } : {}) })
  const sendHere = () => here && onSend({ lat: round(here.lat), lon: round(here.lon) })
  const goTo = (p: Near) => {
    setNamed({ label: p.label, address: p.address, lat: p.lat, lon: p.lon })
    setQuery('')
    setSearching(false)
    ;(document.activeElement as HTMLElement | null)?.blur()
    mapRef.current?.map.setView([p.lat, p.lon], 17, { animate: true })
  }
  const refresh = () => {
    const h = hereRef.current
    if (h) mapRef.current?.map.setView([h.lat, h.lon], 17, { animate: true })
    follow({ v: !h })
  }
  const recentre = () => {
    const h = hereRef.current
    if (h) mapRef.current?.map.setView([h.lat, h.lon], 17, { animate: true })
  }
  const nearList = near && point && near.for === `${point.lat.toFixed(3)},${point.lon.toFixed(3)}` ? near.list : []
  const results = words.length >= 3 && found?.for === words ? found.list : undefined
  const row = 'flex w-full items-center gap-3.5 px-4 py-2.5 text-left active:bg-[var(--chat-press)]'
  const roundBtn = 'flex size-9 items-center justify-center rounded-full bg-[var(--chat-surface)] text-[var(--chat-ink)] elevation-flat active:opacity-60'
  return (
    <div role="dialog" aria-modal="true" aria-label="Send location" className="chat fixed inset-0 z-[60]">
      <div className="absolute inset-0 bg-black/40" style={{ animation: 'chat-fade 200ms ease-out both' }} onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 top-[max(0.75rem,var(--status-clear))] flex flex-col overflow-hidden rounded-t-card bg-[var(--chat-sheet)] text-[var(--chat-ink)]" style={{ animation: 'chat-sheet 300ms cubic-bezier(0.32,0.72,0,1) both' }}>
        <div className="flex items-center gap-2 px-3 pb-2 pt-3">
          <button type="button" onClick={onClose} className={roundBtn} aria-label="Cancel">
            <X className="size-5" />
          </button>
          <h2 className="flex-1 text-center text-[17px] font-semibold">Send location</h2>
          <button type="button" onClick={refresh} className={roundBtn} aria-label="Find my location again">
            <RotateCw className="size-[18px]" />
          </button>
        </div>
        <div className="px-3 pb-2">
          <label className="flex h-9 items-center gap-2 rounded-small bg-[var(--chat-search)] px-2.5 text-[var(--chat-meta)]">
            <Search className="size-[18px] shrink-0" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => setSearching(true)}
              onBlur={() => !query && setSearching(false)}
              placeholder="Search or enter an address"
              aria-label="Search or enter an address"
              enterKeyHint="search"
              className="min-w-0 flex-1 bg-transparent text-body/[inherit] text-[var(--chat-ink)] outline-none placeholder:text-[var(--chat-meta)]"
            />
            {query ? (
              <button type="button" onClick={() => (setQuery(''), setSearching(false))} className="flex size-5 items-center justify-center rounded-full bg-[var(--color-ink-faint)] text-[var(--chat-bg)]" aria-label="Clear search">
                <X className="size-3" strokeWidth={3} />
              </button>
            ) : null}
          </label>
        </div>
        <div className="relative min-h-0 flex-1">
          {/* The map fills what the panel leaves. */}
          <div className={cn('absolute inset-x-0 top-0 bg-[var(--chat-press)] transition-[bottom] duration-300', searching ? 'bottom-full' : tall ? 'bottom-[68%]' : 'bottom-[40%]')}>
            <div ref={box} className="absolute inset-0 z-0" />
            {moved ? (
              <div className="pointer-events-none absolute left-1/2 top-1/2 z-[500] flex -translate-x-1/2 -translate-y-full flex-col items-center">
                {/* The callout over the pin: a tap on it sends this place. */}
                <button type="button" onClick={sendPin} className={cn('pointer-events-auto mb-1 max-w-[16rem] rounded-card bg-[var(--chat-surface)]/95 px-3 py-1.5 text-left elevation-floating transition-opacity', moving ? 'opacity-60' : '')}>
                  <span className="block text-body/[inherit] font-medium text-[var(--chat-ink)]">Send this location</span>
                  <span className="block truncate text-fine/[inherit] text-[var(--chat-meta)]">{moving || !pinName ? 'Getting address…' : pinName.label ? [pinName.label, pinName.address].filter(Boolean).join(', ') : `${centre!.lat.toFixed(5)}, ${centre!.lon.toFixed(5)}`}</span>
                </button>
                <MapPin className={cn('size-10 fill-[var(--chat-ink)] text-[var(--chat-bg)] drop-shadow-md transition-transform', moving ? '-translate-y-2' : '')} strokeWidth={1.5} aria-hidden />
              </div>
            ) : null}
            <div className="absolute right-2.5 top-2.5 z-[500] overflow-hidden rounded-card bg-[var(--chat-surface)]/95 elevation-floating">
              <button type="button" onClick={recentre} disabled={!here} className="flex size-11 items-center justify-center text-[var(--chat-ink)] disabled:opacity-35" aria-label="Back to where I am">
                <Navigation className="size-5 fill-current" />
              </button>
            </div>
          </div>
          {/* The panel: grabber, "Nearby places", the rows. */}
          <div className={cn('absolute inset-x-0 bottom-0 flex flex-col rounded-t-card bg-[var(--chat-sheet)] transition-[height] duration-300', searching ? 'h-full' : tall ? 'h-[68%]' : 'h-[40%]')}>
            <div ref={grab} onClick={() => setTall((t) => !t)} className="flex touch-none justify-center pb-1 pt-2" aria-hidden>
              <span className="h-[5px] w-9 rounded-full bg-black/20" />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {results !== undefined || searching ? (
                <>
                  <div className="px-4 pb-1.5 pt-1 text-body/[inherit] text-[var(--chat-meta)]">{words.length < 3 ? 'Type a place or an address' : results === undefined ? 'Searching…' : results.length ? 'Results' : 'Nothing found near here'}</div>
                  {results?.length ? (
                    <ul className="mx-3 divide-y divide-[var(--chat-line)] overflow-hidden rounded-card bg-[var(--chat-surface)]">
                      {results.map((p, n) => (
                        <li key={n}>
                          <button type="button" onClick={() => goTo(p)} className={row}>
                            <KindIcon kind={p.kind} />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-body/[inherit]">{p.label}</span>
                              {p.address ? <span className="block truncate text-fine/[inherit] text-[var(--chat-meta)]">{p.address}</span> : null}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </>
              ) : (
                <>
                  <div className="px-4 pb-1.5 pt-1 text-body/[inherit] text-[var(--chat-meta)]">Nearby places</div>
                  <ul className="mx-3 divide-y divide-[var(--chat-line)] overflow-hidden rounded-card bg-[var(--chat-surface)]">
                    <li>
                      {moved ? (
                        <button ref={hapticTap} type="button" onClick={sendPin} className={row}>
                          <MapPin className="size-6 shrink-0 fill-[var(--chat-ink)] text-[var(--chat-bg)]" strokeWidth={1.5} aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block text-body/[inherit]">Send this location</span>
                            <span className="block truncate text-fine/[inherit] text-[var(--chat-meta)]">{moving || !pinName ? 'Getting address…' : [pinName.label, pinName.address].filter(Boolean).join(', ') || `${centre!.lat.toFixed(5)}, ${centre!.lon.toFixed(5)}`}</span>
                          </span>
                        </button>
                      ) : (
                        <button ref={hapticTap} type="button" disabled={!here} onClick={sendHere} className={cn(row, 'disabled:opacity-60')}>
                          <span className="flex size-6 shrink-0 items-center justify-center rounded-full border-2 border-[var(--chat-ink)]">
                            <span className="size-3 rounded-full bg-[var(--chat-ink)]" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-body/[inherit]">Send your current location</span>
                            <span className="block text-fine/[inherit] text-[var(--chat-meta)]">{here ? `Accurate to ${here.accuracy} m` : (denied ?? 'Finding where you are…')}</span>
                          </span>
                        </button>
                      )}
                    </li>
                    {nearList.map((p, n) => (
                      <li key={n}>
                        <button type="button" onClick={() => onSend({ lat: p.lat, lon: p.lon, label: p.label, ...(p.address ? { address: p.address } : {}) })} className={row}>
                          <KindIcon kind={p.kind} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-body/[inherit]">{p.label}</span>
                            {p.address ? <span className="block truncate text-fine/[inherit] text-[var(--chat-meta)]">{p.address}</span> : null}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </div>
        </div>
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
      const pin = m.L.divIcon({ className: '', iconSize: [36, 36], iconAnchor: [18, 36], html: `<svg viewBox="0 0 24 24" width="36" height="36" fill="${MAP.pin}" stroke="${MAP.pinEdge}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3" fill="${MAP.edge}" stroke="${MAP.pinEdge}"/></svg>` })
      m.L.marker([place.lat, place.lon], { icon: pin, interactive: false }).addTo(m.map)
    })()
    return () => {
      dead = true
      map?.remove()
    }
  }, [place.lat, place.lon])
  const share = () => void navigator.share?.({ title: place.label ?? 'Location', url: mapApps(place, false)[0]!.url }).catch(() => {})
  return (
    <div role="dialog" aria-modal="true" aria-label="Location" className="chat fixed inset-0 z-[60] flex flex-col bg-[var(--chat-surface)] text-[var(--chat-ink)]">
      <div className="flex items-center gap-2 px-2 pb-2 pt-[max(0.5rem,var(--status-clear))]">
        <button type="button" onClick={onClose} className="flex size-10 items-center justify-center rounded-full active:bg-[var(--chat-press)]" aria-label="Back">
          <ArrowLeft className="size-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[17px] font-semibold">{who}</div>
          <div className="text-fine/[inherit] text-[var(--chat-meta)]">{when}</div>
        </div>
        {typeof navigator.share === 'function' ? (
          <button type="button" onClick={share} className="flex size-10 items-center justify-center rounded-full active:bg-[var(--chat-press)]" aria-label="Share location">
            <Share2 className="size-5" />
          </button>
        ) : null}
      </div>
      <div className="relative min-h-0 flex-1 bg-[var(--chat-press)]">
        <div ref={box} className="absolute inset-0 z-0" />
      </div>
      <div className="px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
        <div className="text-[17px] font-medium">{place.label ?? 'Location'}</div>
        <div className="text-small/[inherit] text-[var(--chat-meta)]">{place.address ?? `${place.lat.toFixed(5)}, ${place.lon.toFixed(5)}`}</div>
        <button type="button" onClick={() => setAsking(true)} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-full bg-[var(--chat-mic)] text-body/[inherit] font-medium text-[var(--chat-mic-ink)] active:opacity-80">
          <Navigation className="size-[18px]" aria-hidden /> Open in Maps
        </button>
      </div>
      {asking ? <OpenWith place={place} onClose={() => setAsking(false)} /> : null}
    </div>
  )
}
