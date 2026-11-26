// The one profile form after the first code (R1.3): name, email, birth date,
// gender; 18 and over only.
import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input, Select } from '@/components/ui/input'
import { ErrorText, Spinner } from '@/components/ui/misc'
import { AuthShell, useMe } from '@/components/shell'

export function Profile() {
  const me = useMe()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [f, setF] = useState({ name: '', email: '', birthDate: '', gender: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  if (me.isError) {
    navigate({ to: '/start' })
    return null
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  return (
    <AuthShell title="Tell us about you" subtitle="So Impulse knows who it's working for.">
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError(undefined)
          try {
            await api('/me/profile', f)
            await qc.invalidateQueries({ queryKey: ['me'] })
            navigate({ to: '/get-started' })
          } catch (err) {
            setError((err as Error).message)
          } finally {
            setBusy(false)
          }
        }}
      >
        <Field label="Name">
          <Input autoComplete="name" value={f.name} onChange={set('name')} required autoFocus />
        </Field>
        <Field label="Email">
          <Input type="email" autoComplete="email" value={f.email} onChange={set('email')} required />
        </Field>
        <Field label="Date of birth" hint="You must be 18 or over to use Impulse.">
          <Input type="date" autoComplete="bday" value={f.birthDate} onChange={set('birthDate')} required max={new Date().toISOString().slice(0, 10)} />
        </Field>
        <Field label="Gender">
          <Select className="w-full" value={f.gender} onChange={set('gender')} required>
            <option value="" disabled>
              Choose
            </option>
            <option value="female">Female</option>
            <option value="male">Male</option>
            <option value="non_binary">Non-binary</option>
            <option value="unspecified">Prefer not to say</option>
          </Select>
        </Field>
        <ErrorText>{error}</ErrorText>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy ? <Spinner /> : null} Continue
        </Button>
      </form>
    </AuthShell>
  )
}
