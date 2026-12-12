// Where a person's copy of their data stands, in one word, for the screen that offers it. A rule with nothing of
// the phone in it.

export interface ExportView { id: string; status: 'preparing' | 'ready' | 'failed' | 'expired'; createdAt: string; readyAt: string | null; expiresAt: string | null; size: number | null; downloadedAt: string | null }

/** none: never asked, or the last one has expired. Otherwise the newest one's own state. */
export function exportState(current: ExportView | null | undefined): 'none' | 'preparing' | 'ready' | 'failed' {
  if (!current || current.status === 'expired') return 'none'
  return current.status
}
