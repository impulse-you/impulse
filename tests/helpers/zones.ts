// A time zone by what its clock shows right now, so a test about night or day does not depend on when it runs.
import { localHour } from '../../src/agent/policy.ts'

/** A zone where it is `hour` o'clock at `now`. */
export function zoneAt(hour: number, now = new Date()): string {
  for (let n = -14; n <= 12; n++) {
    const zone = n === 0 ? 'Etc/GMT' : `Etc/GMT${n > 0 ? '+' : ''}${n}`
    if (localHour(now, zone) === hour) return zone
  }
  throw new Error(`no zone at ${hour}`)
}

// The middle of the night and of the day: a test that crosses an hour is still in the one it began in.
export const nightZone = () => zoneAt(2)
export const dayZone = () => zoneAt(13)
