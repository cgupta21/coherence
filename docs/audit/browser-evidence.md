# Browser evidence

Local Chrome with isolated contexts, temporary accounts and PostgreSQL. Time samples are edit-to-observation with polling, measured once per group. Addresses and session material are excluded.

## Production-build harness

- 24 passing checks and one failed SQL assertion caused by the harness querying the wrong chat column. The supplemental run used the correct column and verified live two-browser delivery and one persisted chat row.
- Captured zero uncaught page exceptions. There were eight console errors, five WebSocket warnings, seven HTTP error responses and one network-failed request. Console and request counts reflect separate events for some of the same failures.
- The seven HTTP events were three `GET /api/me` → 401 after session logout, one revoked document GET → 404 and three frontend `GET /health` → 404.
- The failed request was `POST /api/presence` → `net::ERR_INTERNET_DISCONNECTED` during the offline test. The five warnings reported that navigation or offline activity closed a WebSocket before setup completed.
- Two editors converged with a 286-byte Yjs state after 919 ms. Five converged with a 465-byte state after 929 ms. Ten converged with an 861-byte state after 1,004 ms. In each round every labeled edit existed in the decoded PostgreSQL state. State sizes reflect cumulative rounds on one document.
- Screenshots come from normal Chrome views of the local app with synthetic content. The mobile measurements were 320→320 px and 390→390 px [viewport→document width] on the landing page and 390→390 px in the workspace.

## Supplemental PostgreSQL-backed harness

- Four pass, one fail. Chat, XLSX import, code file import and restart/merge passed. The rename-preservation assertion failed. A previous run reached the same other four passes and had a test locator timeout at rename; the scoped locator fixed the harness.
- The supplemental retry logged zero uncaught page exceptions, one offline console error, three transient socket warnings and one offline presence request failure.
- The restart check read `BeforeRestart` from PostgreSQL, stopped Bun, added `DuringRestart` in the still-open browser, verified the database did not yet contain the second marker, restarted the backend against the same database and waited for Synced. PostgreSQL then held both markers in a 272-byte Yjs state.
- For rename, both collaborators opened the same workspace and synced. The editor confirmed `ConcurrentRenameMarker` appeared in the original file while offline. The owner renamed `README.md` to `RENAMED.md`. After reconnect and Synced, direct SQL and Yjs decode showed no original path, a new path and no marker in its text or the persisted preview.

## Stock browser suite

- First invocation confirmed ten distinct active contexts and large-document synchronization. The same-line stage timed out on convergence. The proxy logged repeated `ECONNRESET`.
- Second invocation completed seven proof points through duplicate/out-of-order state idempotence. The same-user second tab timed out after 30 seconds waiting for the load event at `test/browser-collaboration.ts:234`. Ten-browser rapid-edit, restart and final wire-state equality sections were unexecuted by this script.

