// The composer's camera and mic as WhatsApp draws them on an iPhone, measured from the owner's screenshot at 3x
// (2026-12-03), in points: a camera 23 x 17.4 with a bump on top, a lens of radius 5 and a flash dot.

export function CameraGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="-1 -1 25 19.4" width="25" height="19.4" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" aria-hidden className={className}>
      <path d="M2.6 2H3.9L5.5.4Q5.9 0 6.5 0H14Q14.6 0 15 .4L16.7 2H20.4A2.6 2.6 0 0 1 23 4.6V14.8A2.6 2.6 0 0 1 20.4 17.4H2.6A2.6 2.6 0 0 1 0 14.8V4.6A2.6 2.6 0 0 1 2.6 2Z" />
      <circle cx="11.3" cy="9.6" r="5" />
      <circle cx="17.9" cy="6.3" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}


/*
 * WhatsApp on Android draws Google's Material icons. These are Material Icons' own paths (Apache License 2.0,
 * Google), matched against the owner's Android screenshot of WhatsApp (2026-12-03): the attach clip, the camera,
 * the solid mic, the back arrow, the outlined phone and the three dots.
 */
const material = (d: string, name: string) =>
  function Icon({ className }: { className?: string }) {
    return (
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden data-icon={name} className={className}>
        <path d={d} />
      </svg>
    )
  }
export const MaterialAttach = material('M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5c0-1.38 1.12-2.5 2.5-2.5s2.5 1.12 2.5 2.5v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z', 'attach')
export const MaterialCamera = material('M14.12 4l1.83 2H20v12H4V6h4.05l1.83-2h4.24M15 2H9L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2h-3.17L15 2zm-3 7c1.65 0 3 1.35 3 3s-1.35 3-3 3-3-1.35-3-3 1.35-3 3-3m0-2c-2.76 0-5 2.24-5 5s2.24 5 5 5 5-2.24 5-5-2.24-5-5-5z', 'camera')
export const MaterialMic = material('M12 14c1.66 0 2.99-1.34 2.99-3L15 5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z', 'mic')
export const MaterialBack = material('M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z', 'back')
export const MaterialCall = material('M6.54 5c.06.89.21 1.76.45 2.59l-1.2 1.2c-.41-1.2-.67-2.47-.76-3.79h1.51m9.86 12.02c.85.24 1.72.39 2.6.45v1.49c-1.32-.09-2.59-.35-3.8-.75l1.2-1.19M7.5 3H4c-.55 0-1 .45-1 1 0 9.39 7.61 17 17 17 .55 0 1-.45 1-1v-3.49c0-.55-.45-1-1-1-1.24 0-2.45-.2-3.57-.57-.1-.04-.21-.05-.31-.05-.26 0-.51.1-.71.29l-2.2 2.2c-2.83-1.45-5.15-3.76-6.59-6.59l2.2-2.2c.28-.28.36-.67.25-1.02C8.7 6.45 8.5 5.25 8.5 4c0-.55-.45-1-1-1z', 'call')
export const MaterialMore = material('M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z', 'more')
export const MaterialPin = material('M14 4v5c0 1.12.37 2.16 1 3H9c.65-.86 1-1.9 1-3V4h4m3-2H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3V4h1c.55 0 1-.45 1-1s-.45-1-1-1z', 'pin')
export const MaterialGroup = material('M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z', 'group')
export const MaterialArchive = material('M20.54 5.23l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.16.55L3.46 5.23C3.17 5.57 3 6.02 3 6.5V19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.48-.17-.93-.46-1.27zM6.24 5h11.52l.81.97H5.44l.8-.97zM5 19V8h14v11H5zm8.45-9h-2.9v3H8l4 4 4-4h-2.55z', 'archive')

/**
 * Impulse's picture in Chat: a true circle, the "im" in paper on ink, and in dark the other way round, so it
 * stands out from the dark page instead of melting into it (the owner, 2026-12-03). The square app icon cut to
 * a circle showed its edge at four points and was the page's own colour in dark.
 */
export function ImpulseAvatar({ className, tone }: { className?: string; tone?: 'dark' | 'light' }) {
  // The logo's own shapes drawn in the page, in the text's colour, on a circle of the page's colour: not an image,
  // which Samsung Internet's dark mode dims (it turned the black circle grey on the owner's phone, 2026-12-04), and
  // not lettering, which sat off centre.
  const look = tone === 'dark' ? 'bg-[#16171a] text-[#fbfbfa]' : tone === 'light' ? 'bg-[#fbfbfa] text-[#16171a]' : 'bg-[#16171a] text-[#fbfbfa] dark:bg-[#fbfbfa] dark:text-[#16171a]'
  return (
    <span className={`block overflow-hidden rounded-full ${look} ${className ?? ''}`} aria-hidden>
      <svg viewBox="0 0 32 32" className="size-full">
        <g transform="translate(5.250 24.332) scale(0.02347 -0.02347)" fill="currentColor">
          <path d="M114 605Q93 605 78.5 620.0Q64 635 64 658Q64 681 78.5 695.5Q93 710 114 710Q135 710 149.0 695.5Q163 681 163 658Q163 635 149.0 620.0Q135 605 114 605ZM30 0Q15 0 15 11Q15 20 28 23L40 25Q65 29 72.0 37.5Q79 46 79 67V403Q79 421 73.5 427.5Q68 434 54 436L33 439Q20 440 20 450Q20 458 36 461Q67 466 86.0 477.0Q105 488 123 504Q132 513 138 513Q147 513 147 501V67Q147 46 153.0 37.0Q159 28 176 26L201 23Q212 21 212 12Q212 0 197 0Z" /><path transform="translate(223 0)" d="M30 0Q15 0 15 11Q15 20 28 23L40 25Q61 29 67.5 37.5Q74 46 74 67V403Q74 421 68.5 427.5Q63 434 49 436L28 439Q15 440 15 450Q15 458 31 461Q62 466 78.5 477.0Q95 488 113 504Q122 513 128 513Q137 513 137 501V456Q137 449 143.0 445.5Q149 442 156 449Q197 488 227.5 502.0Q258 516 289 516Q318 516 340.5 500.5Q363 485 374 454Q377 446 384.5 444.5Q392 443 399 450Q440 488 470.0 502.0Q500 516 531 516Q573 516 599.5 484.5Q626 453 626 392V67Q626 46 632.5 37.5Q639 29 660 26L682 23Q693 21 693 11Q693 0 681 0H510Q496 0 496 11Q496 21 507 23L521 25Q544 28 551.0 37.0Q558 46 558 67V381Q558 430 540.5 450.0Q523 470 493 470Q463 470 438.5 451.5Q414 433 399.0 402.5Q384 372 384 335V67Q384 46 391.0 37.5Q398 29 420 26L442 23Q453 21 453 11Q453 0 441 0H271Q257 0 257 11Q257 21 268 23L282 25Q303 28 309.5 37.0Q316 46 316 67V381Q316 430 298.5 450.0Q281 470 251 470Q221 470 196.5 451.5Q172 433 157.0 402.5Q142 372 142 335V67Q142 46 148.5 37.0Q155 28 176 26L203 23Q214 21 214 12Q214 0 199 0Z" />
        </g>
      </svg>
    </span>
  )
}

/** A group's picture: the emoji its Impulse picked for the plan, on the avatar colour. */
export function GroupPicture({ emoji, className }: { emoji: string; className?: string }) {
  return (
    <span role="img" aria-label="Group picture" className={`flex size-full select-none items-center justify-center bg-[var(--chat-avatar)] leading-none ${className ?? ''}`}>
      {emoji}
    </span>
  )
}

/** A group's face: its picture, or WhatsApp's two people while it has none. */
export function GroupFace({ picture, size }: { picture?: string; size: 'sm' | 'md' | 'lg' | 'xl' }) {
  const emoji = { sm: 'text-[22px]', md: 'text-2xl', lg: 'text-[28px]', xl: 'text-5xl' }[size]
  const icon = { sm: 'size-[24px]', md: 'size-[27px]', lg: 'size-[31px]', xl: 'size-[60px]' }[size]
  if (picture) return <GroupPicture emoji={picture} className={emoji} />
  return (
    <span className="group-face flex size-full items-center justify-center rounded-full bg-[var(--chat-group-face,var(--chat-avatar))] text-[var(--chat-group-face-ink,var(--chat-avatar-ink))]">
      <MaterialGroup className={icon} />
    </span>
  )
}
