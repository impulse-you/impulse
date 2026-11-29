// Service marks, drawn in ink so they sit quietly with the rest of the page (simple-icons, CC0). Only for
// services Impulse actually works with today: a logo beside something that is not available yet would
// suggest an integration that does not exist.
import { siGithub, siGoogle, siLinear, siNotion, siTelegram, siWhatsapp } from 'simple-icons'

const ICONS = { whatsapp: siWhatsapp, telegram: siTelegram, google: siGoogle, github: siGithub, notion: siNotion, linear: siLinear } as const
export type Brand = keyof typeof ICONS

export const hasBrand = (id: string): id is Brand => id in ICONS

export function BrandIcon({ id }: { id: Brand }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" role="img" aria-hidden>
      <path d={ICONS[id].path} />
    </svg>
  )
}
