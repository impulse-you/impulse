// What Impulse asks of OpenStreetMap's data, kept apart from any route so a task can use it as well as Chat's
// map (web/maps.ts): a hotel guide measures distances and draws its map with the same rules the chat follows.

/** Metres between two points in a straight line, on a sphere the size of the Earth (close enough for a town). */
export function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const k = Math.PI / 180
  const x = (a.lon - b.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k)
  return Math.round(Math.hypot(x, (a.lat - b.lat) * k) * 6371000)
}
