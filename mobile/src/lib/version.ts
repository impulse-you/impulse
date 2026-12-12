// Whether this build is still served. The server says the oldest build of the app it works with (GET
// /api/version); an older one shows only "Update Impulse", so a change the app must have can be made without
// leaving old builds half working. A build that cannot ask (no connection) is let through: the next call says so.

/** True when `build` is older than the oldest the server serves. A build with no number (a developer's) never is. */
export const tooOld = (build: number, min: number | undefined) => build > 0 && typeof min === 'number' && build < min
