import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Row } from '@/components/ui/card'
import { Confirm } from '@/components/ui/dialog'
import { attempt } from '@/components/ui/toast'

/**
 * "Delete imported data", a row on Data and privacy: what Impulse kept from their connected accounts (what it
 * noticed in their mail and calendar, the orders it found there) goes, and the accounts are disconnected. It sat on
 * the What Impulse knows page until that page went (as Instinct has none).
 */
export function DeleteImportedRow() {
  const qc = useQueryClient()
  const [clearing, setClearing] = useState(false)
  return (
    <>
      <Row title="Delete imported data" detail="Removes what Impulse kept from your connected accounts and disconnects them.">
        <Button size="sm" variant="outline" aria-label="Delete imported data" onClick={() => setClearing(true)}>Delete</Button>
      </Row>
      <Confirm
        open={clearing}
        onOpenChange={setClearing}
        title="Delete imported data?"
        description="What Impulse kept from your connected accounts is removed, including what it noticed in your mail and calendar and the orders it found there. Your accounts are disconnected, and you can connect them again at any time."
        action="Delete"
        onConfirm={async () => {
          if (await attempt(() => api('/me/delete-imported', {}), 'Imported data deleted')) await qc.invalidateQueries()
        }}
      />
    </>
  )
}
