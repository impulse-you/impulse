# Impulse on E2B

## Shape

Each user has up to two long-lived sandboxes, found by metadata
(`app=impulse`, `userId`, `kind`):

| Kind | Template | Holds |
|---|---|---|
| `browser` | `impulse-browser` | headed Chrome with the user's logins; DevTools on 9222 |
| `computer` | `impulse-computer` | files, code, documents, media tools |

- **Sleep:** both are created with `lifecycle: { onTimeout: 'pause', autoResume: true }`.
  A pause keeps memory, so the next task resumes with Chrome still logged in.
  Paused sandboxes are kept indefinitely and are not billed for compute.
- **Private:** `network.allowPublicTraffic: false`. Every request to a sandbox
  URL carries the `e2b-traffic-access-token` header. The token is stored at
  create (`SandboxRegistry`), because a later connect may not return it. The
  database holds it sealed as the vault is, for that sandbox only, so opening
  one the first time in a process needs KMS.
- **Pinned primary:** the registry also records each user's primary sandbox
  id. A fork may carry the same metadata, so a metadata search alone could
  return a fork; it is only the fallback (oldest first).
- **One primary lease at a time** per process: releasing pauses the sandbox,
  which would freeze a second holder. Parallel work takes forks. Across
  processes this needs a database lock (todo with the job queue).
- **DevTools:** Chrome binds 127.0.0.1:9222. The backend reaches it at
  `https://9222-<id>.<domain>` with `maskRequestHost: 'localhost:${PORT}'`,
  since Chrome refuses DevTools requests for any other Host.
- **Long tasks:** the timeout is a deadline from the last connect, not an
  idle timer. A held lease calls `setTimeout(idleMs)` every `keepAliveMs` so
  a 12-minute task is not paused under the agent.
- **Duplicate creates:** one `ensure()` in flight per user and kind in a
  process, plus an `idempotencyKey` per user, kind, replaced sandbox and
  10-minute window across processes. Including the replaced sandbox's id
  means recreating a primary that died inside the window is not answered
  with the dead one.
- **Parallel browsing:** `Sandbox.fork` copies the browser sandbox as it is,
  logins included. A fork is destroyed when its lease ends, so only the
  primary ever saves new logins. Five browsers per user at most.
- **Orphans:** a fork whose copy of the app died before its lease ended
  pauses and stays paused, signed in. Only where `IMPULSE_SANDBOX_SWEEP=1`
  (production), every 15 minutes the leading copy lists
  `{ app: 'impulse' }` and kills a sandbox only when it is paused, started
  over an hour ago, belongs to a person in this database whose browser is
  not leased, and is not the pinned primary of a live account. A deleted
  account's sandboxes are all killed. For a live account only a spare
  browser is killed, because it comes back from the saved profile. A spare
  computer is logged and kept, because its files have no other copy. A
  live person with no primary of that kind pinned is left alone, as is
  anyone the database does not know. A failed listing or lookup kills
  nothing. Previews, developers' machines and copied databases never
  sweep, because they would judge production's sandboxes by a database
  that is not theirs.
- **Account deletion** kills the person's registry rows and everything E2B
  lists under their id (forks carry it). A sandbox whose kill fails keeps
  its row, and the sweep kills it later.
- **Per-user IP (later):** `network.egressProxy` takes a SOCKS5 proxy with
  credentials, so each user's sandboxes can leave from an address in their
  own country.

## Where a user's logins live

- **Fast path:** the paused snapshot. The next task resumes with Chrome
  running and logged in.
- **Durable copy:** on release, the primary's Chrome profile (caches
  excluded) is exported to a `ProfileStore` (R2 in production) if the last
  copy is older than `profileEveryMs` (default 6 h). It is restored into any
  browser sandbox that has to be made fresh: the old one was lost, or a new
  template version is rolled out (a paused sandbox keeps its old Chrome).
  R2 holds it sealed as the vault is (`profile:<userId>`). A copy saved before
  sealing (plain gzip) is read as it is and sealed on the next save. A
  release reads only the saved time, from the object's metadata (a HEAD), so
  it downloads and unseals nothing.
- **Unresumable snapshot:** E2B refuses to resume with memory a snapshot
  taken while its guest agent was not answering (409
  `sandbox_snapshot_guest_agent_unresponsive`, or `envdUnresponsiveAtPause`
  in the listing). `ensure()` resumes it with `onResume: 'reboot'`, which
  cold-boots from disk (the profile is on disk), and restarts Chrome.
- The profile path is set once, as `IMPULSE_PROFILE` in the browser
  template's environment. Export and import are done by the template's own
  `impulse-profile` script, so no backend command matches Chrome with
  `pkill` (a pattern on a command line also matches the shell running it).
  Import checks the archive, holds the start script's restart loop, swaps
  the profile and lets Chrome come back once on it.
- The start script takes a lock, so running it again after a cold boot is
  a no-op if Chrome is already up.
- A failed export is reported through `warn` and does not fail the task.

## Spike results

Not run yet: it needs `E2B_API_KEY`. `npm run e2b:spike` prints this table.

| What | Result |
|---|---|
| create browser sandbox + DevTools reachable | pending |
| pause (memory kept) | pending |
| resume + DevTools reachable | pending |
| Chrome survived the pause | pending |
| traffic token returned by connect | pending |
| DevTools without the token | pending (expect 403) |
| fork 2 browsers | pending |
| fork has the primary's cookie | pending |
| profile export (time, archive size) | pending |
| fork metadata and lifecycle | pending (if forks auto-pause, leaked forks need a reaper) |
| new sandbox after the primary is killed; logins restored | pending |
| held lease after 45 s with a 20 s timeout | pending (expect running) |
| unheld sandbox after 35 s with a 20 s timeout | pending (expect paused) |

## If the spike disagrees

- **DevTools not reachable through the host URL:** run a small forwarder in
  the sandbox from `0.0.0.0:9223` to `127.0.0.1:9222` and use port 9223.
- **Fork does not carry logins, or is slow:** fall back to one browser per
  user and queue parallel tasks.
- **Pause of a 4 GiB sandbox is too slow** (docs say about 4 s per GiB): drop
  the browser template to 2 GiB.

## Live spike results (2026-11-26, E2B, templates at 2 vCPU / 4 GB)

| What | Result |
|---|---|
| Create a browser sandbox, DevTools reachable | 8.8 s |
| Playwright connects over DevTools through the private host | 2.0 s |
| `navigator.webdriver` | false |
| DevTools without the traffic token | 403 (refused) |
| Traffic token returned by connect | yes |
| Profile export (with live-cookie snapshot) | 11.4 s, 1.7 MB archive |
| Pause with memory | 0.7 s |
| Resume, DevTools reachable | 1.2 s |
| Chrome survives pause with its tab | yes |
| Fork 2 browsers | 6.6 s; forks carry the primary's cookies, metadata and auto-pause |
| Replace a lost primary and restore the profile | 12.8 s |
| Logins restored after the primary is lost | yes |
| Held lease past a 20 s timeout | stays running (keep-alive works) |
| Unheld sandbox past a 20 s timeout | paused |

**Fixes the spike forced:**
- E2B's `Template.copy` refuses absolute paths: the browser template copies its
  scripts relative to `e2b/`.
- Template environment variables reach the start command but not later
  `commands.run` calls: `impulse-profile` falls back to the profile path.
- Chrome writes cookies to disk only every ~30 s, so a profile copied soon after
  a sign-in lost it. Each export now also saves the live cookies (read over
  DevTools) into the profile, and a restore writes them back into Chrome. The
  cookie file and the archive are removed from the sandbox after each export
  and each restore, whether or not it worked.
