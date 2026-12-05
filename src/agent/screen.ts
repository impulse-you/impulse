// Computer use (the "computer" toolset): the task agent sees the person's
// browser as screenshots and acts with real mouse and keyboard events at
// pixel positions, like a person at the screen. A fallback for what page
// structure can't reach: canvas maps, seat pickers, custom widgets, drags.
//
// The same rules hold as for structured clicks: a click, a drag, Enter or
// Space that would pay is refused without an approval, however it is typed,
// and vault fields stay masked in screenshots.
import { randomUUID } from 'node:crypto'
import type { Page } from 'playwright-core'
import { putObject } from '../storage/r2.ts'
import type { BrowserSession } from './browser.ts'
import { NEEDS_APPROVAL, pressCommits } from './task.ts'

type Content = Array<Record<string, unknown>> | string

const MODS: Record<string, string> = { ctrl: 'Control', control: 'Control', shift: 'Shift', alt: 'Alt', super: 'Meta', cmd: 'Meta', meta: 'Meta' }
const KEYS: Record<string, string> = { return: 'Enter', enter: 'Enter', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', space: ' ', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', page_up: 'PageUp', page_down: 'PageDown', pageup: 'PageUp', pagedown: 'PageDown', home: 'Home', end: 'End' }

/** "ctrl+shift+s" → "Control+Shift+S" (Playwright's key names). */
export function keyCombo(text: string): string {
  return text.split('+').map((k) => {
    const l = k.trim().toLowerCase()
    return MODS[l] ?? KEYS[l] ?? (l.length === 1 ? l.toUpperCase() : k.trim().replace(/^./, (c) => c.toUpperCase()))
  }).join('+')
}

/** Runs one computer-toolset member call against the session's page. */
export function computerFor(session: BrowserSession, userId?: string) {
  let cursor: [number, number] = [0, 0]
  /**
   * A look at the screen. A whole-screen look is also kept, with an id the task can name in its result, the
   * same as browser_screenshot: a task once looked at a filled cart this way, had nothing to attach, and the
   * person was sent the code-entry screen instead.
   */
  const shot = async (page: Page, clip?: { x: number; y: number; width: number; height: number }): Promise<Content> => {
    const png = await page.screenshot({ mask: session.secretFields, timeout: 20_000, ...(clip ? { clip } : {}) })
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } }
    if (clip || !userId) return [image]
    const key = `shots/${userId}/${randomUUID()}.png`
    const kept = await putObject(key, png, 'image/png').then(() => true, () => false)
    if (!kept) return [image]
    session.screenshots.push(key)
    return [image, { type: 'text', text: `Screenshot id: ${key}` }]
  }
  const withMods = async (page: Page, text: unknown, act: () => Promise<void>) => {
    const mods = text ? String(text).split('+').map((m) => MODS[m.trim().toLowerCase()]).filter(Boolean) as string[] : []
    for (const m of mods) await page.keyboard.down(m)
    try {
      await act()
    } finally {
      for (const m of mods.reverse()) await page.keyboard.up(m)
    }
  }
  /** A click at a point, or a key on whatever has the focus, that would pay is refused (see pressCommits). */
  const refusePay = async (page: Page, how: { x: number; y: number } | { key: string }) => {
    if (await pressCommits(page, how)) throw new Error(NEEDS_APPROVAL)
  }
  return async (name: string, input: Record<string, unknown>): Promise<Content> => {
    const page = await session.page()
    const at = (input.coordinate as [number, number] | undefined) ?? cursor
    switch (name) {
      case 'screenshot':
        return shot(page)
      case 'zoom': {
        const [x0, y0, x1, y1] = input.region as [number, number, number, number]
        return shot(page, { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) })
      }
      case 'left_click':
      case 'right_click':
      case 'middle_click':
      case 'double_click':
      case 'triple_click': {
        if (name !== 'right_click') await refusePay(page, { x: at[0], y: at[1] })
        const button = name === 'right_click' ? 'right' : name === 'middle_click' ? 'middle' : 'left'
        const clickCount = name === 'double_click' ? 2 : name === 'triple_click' ? 3 : 1
        await withMods(page, input.text, () => page.mouse.click(at[0], at[1], { button, clickCount }))
        cursor = at
        await page.waitForTimeout(400)
        return 'OK'
      }
      case 'left_click_drag': {
        const [sx, sy] = input.start_coordinate as [number, number]
        // A drag that starts and ends on the same button clicks it.
        await refusePay(page, { x: sx, y: sy })
        await refusePay(page, { x: at[0], y: at[1] })
        await withMods(page, input.text, async () => {
          await page.mouse.move(sx, sy)
          await page.mouse.down()
          await page.mouse.move(at[0], at[1], { steps: 12 })
          await page.mouse.up()
        })
        cursor = at
        return 'OK'
      }
      case 'mouse_move':
        await page.mouse.move(at[0], at[1])
        cursor = at
        return 'OK'
      case 'left_mouse_down':
        await refusePay(page, { x: cursor[0], y: cursor[1] })
        await page.mouse.down()
        return 'OK'
      case 'left_mouse_up':
        await page.mouse.up()
        return 'OK'
      case 'cursor_position':
        return `[${cursor[0]}, ${cursor[1]}]`
      case 'scroll': {
        const amount = Number(input.scroll_amount ?? 3) * 100
        const dir = String(input.scroll_direction)
        // The mouse stays where it scrolled, so a press after it is checked there.
        await page.mouse.move(at[0], at[1])
        cursor = at
        await withMods(page, input.text, () => page.mouse.wheel(dir === 'left' ? -amount : dir === 'right' ? amount : 0, dir === 'up' ? -amount : dir === 'down' ? amount : 0))
        await page.waitForTimeout(300)
        return 'OK'
      }
      case 'type': {
        // Typing presses a key for each letter: a newline is Enter and a space is Space. Each newline is checked
        // against whatever has the focus then, since the Enter before it may have moved on to the next step.
        // Letters and spaces leave the focus where it is, so one check covers the spaces up to the next newline:
        // a check for every space made a long note seconds slower on a remote browser.
        let spaceChecked = false
        for (const part of String(input.text).match(/[\n\r ]|[^\n\r ]+/g) ?? []) {
          if (part === '\n' || part === '\r') {
            await refusePay(page, { key: part })
            spaceChecked = false
          } else if (part === ' ' && !spaceChecked) {
            await refusePay(page, { key: part })
            spaceChecked = true
          }
          await page.keyboard.type(part, { delay: 15 })
        }
        return 'OK'
      }
      case 'key': {
        const combo = keyCombo(String(input.text))
        // Checked before every press: the press before may have moved the focus or the page to the pay button.
        for (let n = 0; n < Math.min(100, Number(input.repeat ?? 1)); n++) {
          await refusePay(page, { key: combo })
          await page.keyboard.press(combo)
        }
        await page.waitForTimeout(300)
        return 'OK'
      }
      case 'hold_key': {
        const k = keyCombo(String(input.text))
        await refusePay(page, { key: k })
        await page.keyboard.down(k)
        await page.waitForTimeout(Math.min(300, Number(input.duration ?? 1)) * 1000)
        await page.keyboard.up(k)
        return 'OK'
      }
      case 'wait':
        await page.waitForTimeout(Math.min(30, Number(input.duration ?? 1)) * 1000)
        return 'OK'
      default:
        throw new Error(`unsupported computer action ${name}`)
    }
  }
}
