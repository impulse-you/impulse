// The composer's camera and mic as WhatsApp draws them on an iPhone, measured from the owner's screenshot at 3x
// (2026-12-03), in points: a camera 23 x 17.4 with a bump on top, a lens of radius 5 and a flash dot; a mic of a
// solid capsule 6 x 11.4 on a thin stand, 12 x 17 in all.

export function CameraGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="-1 -1 25 19.4" width="25" height="19.4" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round" aria-hidden className={className}>
      <path d="M2.6 2H3.9L5.5.4Q5.9 0 6.5 0H14Q14.6 0 15 .4L16.7 2H20.4A2.6 2.6 0 0 1 23 4.6V14.8A2.6 2.6 0 0 1 20.4 17.4H2.6A2.6 2.6 0 0 1 0 14.8V4.6A2.6 2.6 0 0 1 2.6 2Z" />
      <circle cx="11.3" cy="9.6" r="5" />
      <circle cx="17.9" cy="6.3" r="1" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function MicGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="-0.3 -0.2 12.2 17.2" width="12.2" height="17.2" aria-hidden className={className}>
      <rect x="2.9" y="0" width="6" height="11.4" rx="3" fill="currentColor" />
      <path d="M.7 7.3A5.15 5.15 0 0 0 11 7.3M5.85 12.45V16.3" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" />
    </svg>
  )
}
