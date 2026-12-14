// The letters on a person's round picture where there is no photo.
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).map((w) => w.replace(/[^\p{L}]/gu, '')).filter(Boolean)
  if (!words.length) return '#'
  return (words[0]![0]! + (words[1]?.[0] ?? '')).toUpperCase()
}
