import { useEffect, useId, useState, type CSSProperties } from 'react'
import { MARK_BOX, MARK_DOT, markFlowPath, markPath } from '../../../../shared/mark.ts'
import { DARK, LIGHT } from '../../../../shared/tokens.ts'

/*
 * WhatsApp on Android draws Google's Material icons. These are Material Icons' own paths (Apache License 2.0,
 * Google), matched against the owner's Android screenshot of WhatsApp (2026-12-03): the send plane, the back arrow, the
 * three dots, the pin, the group and the archive box.
 */
const material = (d: string, name: string) =>
  function Icon({ className }: { className?: string }) {
    return (
      <svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden data-icon={name} className={className}>
        <path d={d} />
      </svg>
    )
  }
/** Material Symbols (Apache License 2.0, Google), drawn on their 960 grid: what WhatsApp's Android bar uses now. */
const symbol = (d: string, name: string) =>
  function Icon({ className }: { className?: string }) {
    return (
      <svg viewBox="0 -960 960 960" width="24" height="24" fill="currentColor" aria-hidden data-icon={name} className={className}>
        <path d={d} />
      </svg>
    )
  }
/** The attach clip, upright, two loops 2 thick: 12.5 by 20, as WhatsApp's (the owner's screenshots, 2026-12-04). */
export const SymbolAttach = symbol('M720-330q0 104-73 177T470-80q-104 0-177-73t-73-177v-370q0-75 52.5-127.5T400-880q75 0 127.5 52.5T580-700v350q0 46-32 78t-78 32q-46 0-78-32t-32-78v-370h80v370q0 13 8.5 21.5T470-320q13 0 21.5-8.5T500-350v-350q-1-42-29.5-71T400-800q-42 0-71 29t-29 71v370q-1 71 49 120.5T470-160q70 0 119-49.5T640-330v-390h80v390Z', 'attach')
/** The camera, 20 by 18 with a 2 line. */
export const SymbolCamera = symbol('M480-260q75 0 127.5-52.5T660-440q0-75-52.5-127.5T480-620q-75 0-127.5 52.5T300-440q0 75 52.5 127.5T480-260Zm0-80q-42 0-71-29t-29-71q0-42 29-71t71-29q42 0 71 29t29 71q0 42-29 71t-71 29ZM160-120q-33 0-56.5-23.5T80-200v-480q0-33 23.5-56.5T160-760h126l74-80h240l74 80h126q33 0 56.5 23.5T880-680v480q0 33-23.5 56.5T800-120H160Zm0-80h640v-480H638l-73-80H395l-73 80H160v480Zm320-240Z', 'camera')
/** The solid mic in the round button: capsule and stand with a 2 line, 14.1 by 19 at 24.2px (the owner's Android screenshots, 2026-12-04). */
export const SymbolMic = symbol('M480-400q-50 0-85-35t-35-85v-240q0-50 35-85t85-35q50 0 85 35t35 85v240q0 50-35 85t-85 35Zm0-240Zm-40 520v-123q-104-14-172-93t-68-184h80q0 83 58.5 141.5T480-320q83 0 141.5-58.5T680-520h80q0 105-68 184t-172 93v123h-80Z', 'mic')
/** The lock over Android's held mic, shut and open: Material's "lock" and "lock open", filled (Apache 2.0). */
export const SymbolLock = symbol('M240-80q-33 0-56.5-23.5T160-160v-400q0-33 23.5-56.5T240-640h40v-80q0-83 58.5-141.5T480-920q83 0 141.5 58.5T680-720v80h40q33 0 56.5 23.5T800-560v400q0 33-23.5 56.5T720-80H240Zm120-560h240v-80q0-50-35-85t-85-35q-50 0-85 35t-35 85v80Z', 'lock')
export const SymbolLockOpen = symbol('M240-640h360v-80q0-50-35-85t-85-35q-50 0-85 35t-35 85h-80q0-83 58.5-141.5T480-920q83 0 141.5 58.5T680-720v80h40q33 0 56.5 23.5T800-560v400q0 33-23.5 56.5T720-80H240q-33 0-56.5-23.5T160-160v-400q0-33 23.5-56.5T240-640Z', 'lock-open')
/** WhatsApp Web's voice note bar: Material's "delete" and "play arrow" (Apache 2.0). */
export const SymbolDelete = symbol('M280-120q-33 0-56.5-23.5T200-200v-520h-40v-80h200v-40h240v40h200v80h-40v520q0 33-23.5 56.5T680-120H280Zm400-600H280v520h400v-520ZM360-280h80v-360h-80v360Zm160 0h80v-360h-80v360ZM280-720v520-520Z', 'delete')
export const SymbolPlay = symbol('M320-200v-560l440 280-440 280Z', 'play')
/** The jump-down button's arrows on Android, as WhatsApp's: Material's "keyboard double arrow down" (Apache 2.0). */
export const SymbolDoubleDown = symbol('M480-200 240-440l56-56 184 183 184-183 56 56-240 240Zm0-240L240-680l56-56 184 183 184-183 56 56-240 240Z', 'double-down')
/** WhatsApp Web's jump-down arrow, rounded: Material's "keyboard arrow down", rounded (Apache 2.0). */
export const SymbolArrowDownRounded = symbol('M480-361q-8 0-15-2.5t-13-8.5L268-556q-11-11-11-28t11-28q11-11 28-11t28 11l156 156 156-156q11-11 28-11t28 11q11 11 11 28t-11 28L508-372q-6 6-13 8.5t-15 2.5Z', 'arrow-down-rounded')
/** WhatsApp Web's attach "+": two strokes 2 thick across 16 (the owner's WhatsApp Web, 2026-12-04). */
export const SymbolAdd = symbol('M440-440H200v-80h240v-240h80v240h240v80H520v240h-80v-240Z', 'add')
/** WhatsApp Web's mic: the capsule outlined, with its stand. */
export const SymbolMicOutline = symbol('M480-400q-50 0-85-35t-35-85v-240q0-50 35-85t85-35q50 0 85 35t35 85v240q0 50-35 85t-85 35Zm0-240Zm-40 520v-123q-104-14-172-93t-68-184h80q0 83 58.5 141.5T480-320q83 0 141.5-58.5T680-520h80q0 105-68 184t-172 93v123h-80Zm40-360q17 0 28.5-11.5T520-520v-240q0-17-11.5-28.5T480-800q-17 0-28.5 11.5T440-760v240q0 17 11.5 28.5T480-480Z', 'mic-outline')
/** Send: a solid paper plane pointing right, as WhatsApp's send button (the owner, 2026-12-04). Material's "send" (Apache 2.0). */
export const MaterialSend = material('M3.4 20.4l17.45-7.48a1 1 0 0 0 0-1.84L3.4 3.6a.993.993 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z', 'send')
export const MaterialBack = material('M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z', 'back')
export const MaterialMore = material('M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z', 'more')
export const MaterialPin = material('M14 4v5c0 1.12.37 2.16 1 3H9c.65-.86 1-1.9 1-3V4h4m3-2H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3V4h1c.55 0 1-.45 1-1s-.45-1-1-1z', 'pin')
export const MaterialGroup = material('M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z', 'group')
export const MaterialArchive = material('M20.54 5.23l-1.39-1.68C18.88 3.21 18.47 3 18 3H6c-.47 0-.88.21-1.16.55L3.46 5.23C3.17 5.57 3 6.02 3 6.5V19c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6.5c0-.48-.17-.93-.46-1.27zM6.24 5h11.52l.81.97H5.44l.8-.97zM5 19V8h14v11H5zm8.45-9h-2.9v3H8l4 4 4-4h-2.55z', 'archive')

/**
 * Impulse's picture: its mark, "im" written by hand in one stroke (shared/mark.ts), in ink on a light disc, and in
 * dark the other way round. It is drawn here and not fetched as a file, so it follows the theme by itself and can
 * move: while Impulse works (`working`) ink flows in at its left border, along the whole "im" and out at its right
 * border, without stopping, as Instinct's figure turns into a scribble. With "reduce motion" on it stays still.
 *
 * `tone` fixes it to one theme's colours where what is behind it does not follow the theme (the call's screen).
 */
export function ImpulseAvatar({ className, tone, working }: { className?: string; tone?: 'dark' | 'light'; working?: boolean }) {
  const still = useReducedMotion()
  const fixed = tone ? (tone === 'dark' ? DARK : LIGHT) : undefined
  const flowing = !!working && !still
  const style = fixed ? ({ '--m-disc': fixed.surface, '--m-ink': fixed.ink, '--m-line': fixed.line } as CSSProperties) : undefined
  return (
    <svg viewBox={`0 0 ${MARK_BOX} ${MARK_BOX}`} aria-hidden style={style} className={`impulse-mark ${className ?? ''}`}>
      <rect width={MARK_BOX} height={MARK_BOX} className="impulse-mark-disc" />
      <circle cx={MARK_BOX / 2} cy={MARK_BOX / 2} r={MARK_BOX / 2 - 0.6} className="impulse-mark-ring" />
      <g transform={`translate(${(MARK_BOX * (1 - MARK_SCALE)) / 2} ${(MARK_BOX * (1 - MARK_SCALE)) / 2}) scale(${MARK_SCALE})`}>
        {/* Still: the mark. Working: only the line the ink flows along, from border to border, with nothing behind it. */}
        {flowing ? <path d={FLOW} pathLength={100} className="impulse-mark-flow" /> : <path d={STROKE} className="impulse-mark-stroke" />}
        {flowing ? null : <circle cx={MARK_DOT.cx} cy={MARK_DOT.cy} r={MARK_DOT.r + 0.5} className="impulse-mark-dot" />}
      </g>
    </svg>
  )
}
/** How much of its disc the mark takes, and its stroke, worked out once. */
const MARK_SCALE = 0.84
const STROKE = markPath()
const FLOW = markFlowPath()

/** Whether the person asked their device for less motion. */
function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)'
  const [on, setOn] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches)
  useEffect(() => {
    if (typeof matchMedia !== 'function') return
    const m = matchMedia(query)
    const f = () => setOn(m.matches)
    m.addEventListener('change', f)
    return () => m.removeEventListener('change', f)
  }, [])
  return on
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
    <span className="flex size-full items-center justify-center bg-[var(--chat-group-face,var(--chat-avatar))] text-[var(--chat-group-face-ink,var(--chat-avatar-ink))]">
      <MaterialGroup className={icon} />
    </span>
  )
}

/**
 * A paper plane fitted to WhatsApp's send glyph on the owner's screenshots, rendered and scored against its pixels
 * until the two differ only on their anti-aliased edges (2026-12-04): a rounded triangle with a wedge cut into its
 * back, drawn about the button's centre so it sits where WhatsApp's does.
 */
function plane(p: { box: number; lx: number; tx: number; h: number; cy: number; nx: number; r: number; nw: number }) {
  return function Plane({ className }: { className?: string }) {
    const id = useId()
    const b = p.box / 2
    return (
      <svg viewBox={`${-b} ${-b} ${p.box} ${p.box}`} width={p.box} height={p.box} aria-hidden className={className}>
        <defs>
          <mask id={id}>
            <rect x={-b} y={-b} width={p.box} height={p.box} fill="#fff" />
            <path d={`M${p.lx - 2} ${p.cy - p.nw / 2}L${p.nx} ${p.cy}L${p.lx - 2} ${p.cy + p.nw / 2}Z`} fill="#000" />
          </mask>
        </defs>
        <path mask={`url(#${id})`} d={`M${p.lx} ${p.cy - p.h}L${p.tx} ${p.cy}L${p.lx} ${p.cy + p.h}Z`} fill="currentColor" stroke="currentColor" strokeWidth={p.r} strokeLinejoin="round" />
      </svg>
    )
  }
}
/** WhatsApp's send on an iPhone, in its 32 button. */
export const IosSend = plane({ box: 30, lx: -5.3, tx: 8.95, h: 6.3, cy: 0.33, nx: 2.8, r: 1.6, nw: 2.2 })
/** WhatsApp's send on Android, in its 48 button. */
export const AndroidSend = plane({ box: 30.44, lx: -7.76, tx: 7.24, h: 6.4, cy: 0, nx: -1.16, r: 2.4, nw: 4.4 })
