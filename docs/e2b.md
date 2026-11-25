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
  create (`TokenStore`), because a later connect may not return it.
- **DevTools:** Chrome binds 127.0.0.1:9222. The backend reaches it at
  `https://9222-<id>.<domain>` with `maskRequestHost: 'localhost:${PORT}'`,
  since Chrome refuses DevTools requests for any other Host.
- **Parallel browsing:** `Sandbox.fork` copies the browser sandbox as it is,
  logins included. A fork is destroyed when its lease ends, so only the
  primary ever saves new logins. Five browsers per user at most.
- **Per-user IP (later):** `network.egressProxy` takes a SOCKS5 proxy with
  credentials, so each user's sandboxes can leave from an address in their
  own country.

This replaces the plan's "save the browser profile to S3 after every lease"
with E2B's own pause and fork. The behaviour a user sees is the same; there
is no upload and download per task.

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

## If the spike disagrees

- **DevTools not reachable through the host URL:** run a small forwarder in
  the sandbox from `0.0.0.0:9223` to `127.0.0.1:9222` and use port 9223.
- **Fork does not carry logins, or is slow:** fall back to one browser per
  user and queue parallel tasks.
- **Pause of a 4 GiB sandbox is too slow** (docs say about 4 s per GiB): drop
  the browser template to 2 GiB.
