// Which accounts a person can connect today, said once for the web client and the app. The server says of each
// connector whether it is set up (`available`): one that is not is shown as coming soon, never as a button that
// would lead nowhere.

/** Offered now: set up on the server, or already connected (so it can still be disconnected). */
export const ready = (c: { connected: boolean; available?: boolean }) => c.connected || c.available === true

/** What stands beside the name of one that is not offered yet. */
export const soonLabel = (c: { beta?: boolean }) => (c.beta ? 'Beta, coming soon' : 'Coming soon')

/** The heading over those not offered yet. */
export const SOON_HEADING = 'More coming soon'
