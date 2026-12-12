# Authentication and collaboration sessions

## Sign-in readiness and feedback

The browser performs a credential-free, no-store `GET /api/health`, through the
same-origin API rewrite or a configured direct backend base. The backend retains
`/health` for existing service probes and returns only `ok` at both health paths.
Concurrent readiness calls share one request; passive calls reuse results for
30 seconds. The deadline covers response headers and body and defaults to five
seconds. An explicit connection retry or credential submission forces a fresh
check. There is no polling loop or external uptime service.

Login/signup distinguish offline, unreachable, unavailable/startup, timeout and
incorrect-credential states without rendering server internals. Credential
requests have a 20-second deadline including response-body consumption. A
synchronous submission guard prevents duplicate requests, and finally clears
loading on all outcomes. Health success does not authenticate a user or promise
that a later credential request will succeed. Expected login401 responses stay in
the form; protected-request401 responses still invoke session-expiry handling.

Forms have persistent associated labels, stable IDs, password-manager autocomplete,
field-level described errors, visible focus and named password visibility controls.
Validation focuses the first invalid field. Status and errors have live-region
semantics; actual screen-reader operation still needs separate verification.
Password reset is explicitly unavailable. Expiry keeps account drafts and
requires explicit sign-in.

## Google and GitHub OAuth setup

Both **Log in** and **Sign up** use the same provider flow. First sign-in creates
and seeds a new Coherence account when the email is available. Returning sign-ins
use the stored provider ID. A verified GitHub email or a Google-hosted email can
link to an existing account. For a third-party email on a Google account, an
existing Coherence account continues to use its existing sign-in method. A
GitHub email service failure during first sign-in asks the user to retry. A
successful GitHub response with no verified address can create a noreply
identity.

### Production callback registration

1. In Google Auth Platform, complete **Branding** and **Audience**, then create a
   **Web application** OAuth client under **Clients**. Add
   `https://coherence-dev.vercel.app/api/auth/google/callback` under **Authorized
   redirect URIs**. The server requests `openid email profile`. Configure the
   intended audience for testing or public sign-in.
   [Google client setup](https://support.google.com/cloud/answer/15549257)
2. In GitHub **Settings → Developer settings → OAuth Apps**, create an OAuth app.
   Set **Homepage URL** to `https://coherence-dev.vercel.app` and **Authorization
   callback URL** to `https://coherence-dev.vercel.app/api/auth/github/callback`.
   Use the exact callback with wildcard matching off. The server requests
   `user:email`. [GitHub OAuth app setup](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app)
   [GitHub callback matching](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#redirect-urls)

Set these variables on the existing **Render** service. Copy each client ID and
its matching client secret directly from that provider's console. Store the
secrets on Render only.

| Render variable | Value |
| --- | --- |
| `CLIENT_ORIGIN` | `https://coherence-dev.vercel.app` |
| `GOOGLE_CLIENT_ID` | Google Web application client ID |
| `GOOGLE_CLIENT_SECRET` | Secret for that Google client |
| `GOOGLE_CALLBACK_URL` | `https://coherence-dev.vercel.app/api/auth/google/callback` |
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | Secret for that GitHub OAuth App |
| `GITHUB_CALLBACK_URL` | `https://coherence-dev.vercel.app/api/auth/github/callback` |
| `COOKIE_SAMESITE_NONE` | `false` or unset for this same-origin topology |

Keep the existing `JWT_SECRET` and `NODE_ENV=production`. `APP_URL` is an
OAuth redirect fallback if `CLIENT_ORIGIN` is unset. The start and callback
requests both pass through the frontend proxy so the callback receives the
same host-only state cookie and can set the session cookie for the frontend.

On **Vercel Production**, `API_PROXY_TARGET=https://coherence-wv26.onrender.com`
routes `/api` to Render and `NEXT_PUBLIC_API_URL` stays unset or empty. OAuth
credentials belong only on the server.

For local development with the Next.js proxy, set `NEXT_PUBLIC_API_URL=`
and `API_PROXY_TARGET=http://localhost:4000` in the client environment. Use
`CLIENT_ORIGIN=http://localhost:3000` and register
`http://localhost:3000/api/auth/google/callback` and
`http://localhost:3000/api/auth/github/callback` with the development clients.

After an approved rollout, use a fresh browser session for each provider.
Start with **Sign up**, confirm arrival at `/app`, sign out, then use
**Log in** with the same provider account and confirm it opens the same
workspace. Verify email/password sign-in independently with an existing account.

## Existing session policy

Password sign-in and OAuth callbacks issue an HS256 JWT in the HttpOnly
`coherence_token` cookie. The server verifies its signed subject, token generation
and expiry. The normal JWT lifetime remains seven days; the cookie can remain for
thirty days. Cookie presence alone does not prove a valid session. Scripts may use
an Authorization Bearer header. Raw JWTs in socket URLs are refused. No silent
refresh or device-session table exists.

REST checks the JWT and current generation, including after reading the request
body. Chat mutations check again after permission and mention lookups, before
submitting the mutation. An operation accepted before expiry may finish persistence
afterward. Accepted edits are not undone at session expiry.

## Tickets and admission

`POST /api/ws-ticket` requires a valid session and document access. Its process-local,
random, one-use entry retains the issuing user ID, document ID, token generation and
absolute signed session deadline. Effective expiry is
`min(issuedAt + min(internalLifetime, 60 seconds), sessionDeadline)`. Client URL/body
parameters never supply trusted authentication metadata. Consumption deletes the
entry even on a document mismatch. `now >= deadline` is invalid. An accompanying
cookie or Bearer credential must match the ticket user and generation. A ticket
cannot adopt a newer generation.

Admission rechecks generation, membership, soft deletion and expiry after room
loading and again before joining. Initial client frames wait during asynchronous
setup in a buffer limited to 64 frames, 32 MiB total and 16 MiB per frame. Successful
admission processes them under the current deadline and role; failed admission
drops them. Code format 2 negotiation and blocked legacy recovery remain required.

## Open sockets and persistence

Each connection keeps its verified generation and deadline. A capped connection
timer closes it with `4401` at expiry, including during setup. Every message and
protected send independently checks freshness without database access. Expiry or
invalidation synchronously disables processing and room delivery, removes awareness,
clears buffered frames and the timer, then closes the transport. Already queued OS
network bytes cannot be recalled. Event-loop suspension can delay a close callback;
the next protected processing/send boundary still checks expiry.

A Yjs operation is accepted at the synchronous freshness check before processing,
after admission. Buffered frames are not yet accepted. Accepted updates remain in
shared state and the serial saver even if the author expires during persistence.
Rejected frames never enter Yjs or receive a successful durability acknowledgement.
No ACK is sent after expiry. A client may conservatively retain an already-persisted,
unacknowledged edit and reconcile it idempotently after sign-in. A rejected viewer
write keeps its fence unsuccessful even after a role upgrade on that connection.

## Revocation and logout

Server-confirmed logout increments global `token_version`, invalidating all of that
account's devices, unused tickets and active/pending sockets. The central rotation
helper synchronously notifies ticket/socket state after the database update. Profile
and avatar changes do not rotate sessions. This version has no password-change or
account-deletion route. Future invalidation paths must use the same helper;
per-device sessions require a separate design.

Rotation requires a still-valid cookie matching the current generation. Logout with
an expired, absent or already-invalidated cookie only clears that browser's cookie;
HTTP 200 alone is not evidence of a new global generation change.

Membership revocation closes affected sockets. Role changes update active and pending
connections; stale asynchronous results cannot overwrite newer role notifications.
A non-overlapping sweep detects database-side changes missed by notifications. Its
default interval is 30 seconds (`WS_REVALIDATE_MS` overrides it). Each sweep has a
10-second budget: failures close affected batches; overruns close all sockets,
refuse new admission and request normal instance retirement. Batched reads group
unique account/document pairs (up to 128), without caching between sweeps. Each
PostgreSQL read uses a 5-second server execution timeout and client deadline on an
exclusively checked-out connection and short transaction. `SET LOCAL` is restored
by commit, including through transaction pooling; failures destroy the connection
and transaction. The overall budget also includes pool waiting.
Embedded reads that cannot be interrupted retire through the same fail-closed
policy. A stuck sweep never silently disables checks on an otherwise serving
instance. The existing 25-second shutdown deadline still bounds a hung drain.
The default expected
detection bound is 40 seconds with a responsive event loop. Natural JWT expiry
does not wait for the sweep. Checks are not a serializable transaction with external
database changes or every business mutation; previously accepted operations may finish.

Offline logout immediately ends the local session and queues server logout. It
cannot claim global invalidation until that request succeeds. A permanently offline
device cannot invalidate another device remotely.

## Expired drafts and sign-in

Socket `4401` or ticket `401` stops credential reconnects and shows an explicit
**Sign in to sync** state. An open workspace keeps the current account's editor and
IndexedDB binding, permitting local edits and ZIP recovery. Remote work stays blocked
until explicit authentication succeeds. Network failures retain bounded retries;
`4403` remains access denial and code-format rejection remains **Code sync blocked**.

Drafts remain in `coherence-account-v2:<account>:<document>`. Same-account sign-in
reconciles them using fresh tickets. A same-profile tab's verified sign-in can resume
another expired tab after a server session check; ordinary network toggles cannot
clear the authentication stop. Another account opens only its own stores, retaining
the original account's drafts without hydrating or sending them. An offline device
cannot know the server deadline; its local/offline status makes no durability claim.
Expired credentials on reconnect require sign-in without clearing drafts.

The service-worker private-response policy, stale-account request guards,
legacy-draft quarantine and local-data deletion policy remain in force. Account
scoping does not encrypt local data or protect against unrestricted profile access.

## Deployment

Deploy backend enforcement first, then the client recovery UI. No schema migration
or session-duration change is required. Restart the single supported sync instance:
this clears old tickets and sockets; clients request fresh tickets. Retain database
ownership locking. Use a forward fix for rollback: reverting enforcement reopens
AUD-003; reverting account scoping or the worker reopens earlier findings.
