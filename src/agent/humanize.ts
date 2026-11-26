// Making texts read like a capable person typed them, not like a chatbot:
// no markdown, no em dashes, a long reply split into a few short bubbles,
// and a typing pause sized to each bubble. Applied to every chat message on
// the way out (not to email, which keeps its paragraphs).

/** Plain chat text: no headings, bold, code fences or em dashes. */
export function plain(text: string): string {
  return text
    .replace(/```[a-z]*\n?|```/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => a ?? b)
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\s*—\s*/g, ', ')
    .replace(/\s*–\s*(?=\D)/g, ', ')
    // People texting don't use semicolons: end the sentence instead. (Not inside links.)
    .replace(/(?<!\S*:\/\/\S*);\s+(\S)/g, (_, c: string) => `. ${c.toUpperCase()}`)
    .replace(/\s+--\s+/g, ', ')
    .replace(/,\s*,/g, ',')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}

/**
 * Splits a reply into chat bubbles at blank lines: at most `max` bubbles,
 * keeping lists and links in one piece (a list stays with its lead-in line).
 */
export function bubbles(text: string, max = 3): string[] {
  const parts = plain(text).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  if (parts.length <= 1) return parts.length ? parts : ['']
  const merged: string[] = []
  for (const p of parts) {
    const isList = /^(•|\d+[.)])\s/.test(p)
    if (merged.length && (isList || merged.length >= max)) merged[merged.length - 1] += `\n\n${p}`
    else merged.push(p)
  }
  return merged
}

/** How long a person would take to type this (ms), capped; 0 when disabled (tests). */
export function typingPause(text: string): number {
  const scale = Number(process.env.IMPULSE_TYPING_DELAY ?? 1)
  if (!scale) return 0
  return Math.round(Math.min(4000, 600 + text.length * 25) * scale)
}
