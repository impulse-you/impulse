// When to offer a passkey without being asked (R14.16). A passkey can be added once a device has been signed in
// long enough to be trusted with one. Until now that was a quiet row in Settings; the person had to find it.
// Now they are asked, once on each device: a second ask after "Not now" would be nagging, and the row stays.

/** Where this device remembers that the offer was made. */
export const ASKED = 'impulse:passkey-offered'

/**
 * Whether to offer now: this device may add a passkey, the person has none, the device can make one (a face,
 * a fingerprint or its lock), and it has not been offered here before.
 */
export function offerPasskey(state: { canAdd: boolean; passkeys: unknown[] } | undefined, device: { canMakePasskey: boolean; offered: boolean }): boolean {
  return !!state && state.canAdd && state.passkeys.length === 0 && device.canMakePasskey && !device.offered
}

/** Whether this device can make a passkey with its own lock. False wherever that cannot be told. */
export async function canMakePasskey(): Promise<boolean> {
  try {
    return typeof PublicKeyCredential !== 'undefined' && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
  } catch {
    return false
  }
}

export const wasOffered = (): boolean => {
  try {
    return localStorage.getItem(ASKED) === '1'
  } catch {
    return true // a browser that keeps nothing would be asked on every visit: don't ask at all
  }
}
export const markOffered = (): void => {
  try {
    localStorage.setItem(ASKED, '1')
  } catch {
    /* nothing to keep it in */
  }
}
