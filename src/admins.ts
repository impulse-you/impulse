// The people who run Impulse: the phone numbers in IMPULSE_ADMIN_PHONES (comma separated, with country code).
// Kept apart, with no imports, so any module can ask without pulling in the web server.

const list = () => (process.env.IMPULSE_ADMIN_PHONES ?? '').split(',').map((p) => p.replace(/[^\d+]/g, '')).filter(Boolean)

export function isAdmin(phone: string | undefined | null): boolean {
  return !!phone && list().includes(phone.replace(/[^\d+]/g, ''))
}
