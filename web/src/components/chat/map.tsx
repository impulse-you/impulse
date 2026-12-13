// A small map centred on a place, with a pin: the picture in a location bubble and in the sheet that asks
// before a location is sent. The tiles come from our own server (lib/map.ts).
import { MapPin } from 'lucide-react'
import { tilesFor, tileUrl, TILE } from '@/lib/map'
import { cn } from '@/lib/utils'

export function MapThumb({ lat, lon, width, height, className, zoom = 15 }: { lat: number; lon: number; width: number; height: number; className?: string; zoom?: number }) {
  return (
    <div className={cn('relative overflow-hidden bg-[var(--chat-press)]', className)} style={{ width, height }}>
      {tilesFor(lat, lon, width, height, zoom).map((t) => (
        <img key={`${t.x}-${t.y}`} src={tileUrl(t)} alt="" draggable={false} loading="lazy" width={TILE} height={TILE} className="absolute max-w-none select-none" style={{ left: t.left, top: t.top, width: TILE, height: TILE }} />
      ))}
      {/* The pin's tip is on the place. */}
      <MapPin className="absolute left-1/2 top-1/2 size-9 -translate-x-1/2 -translate-y-full fill-red-600 text-red-800 drop-shadow" aria-hidden />
      <span aria-hidden className="absolute bottom-0 right-0 rounded-tl-[4px] bg-white/75 px-1 text-[9px] leading-tight text-neutral-800">© OpenStreetMap contributors</span>
    </div>
  )
}
