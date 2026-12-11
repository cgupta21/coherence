# SC-06A regular workspace integration

## Workspace behavior

| Area | Workspace behavior |
| --- | --- |
| Opening and creation | Documents and Quick Notes start with the legacy editor. The workspace mounts the anchored editor only for an `anchored-slices/1` document and an advertised experimental capability. It never opens the legacy provider or attaches its IndexedDB draft to an anchored document. The three other editor types continue through the existing workspace routes. |
| Session and collaboration | The anchored client verifies the active account, opens the authenticated authority socket, and registers writers with the current generation. The workspace uses authority presence and anchored directional selections. Viewers stay read-only. |
| Toolbar and media | The anchored body uses the existing rich editor surface, formatting toolbar, export controls and authenticated uploads. Unsupported structural transactions are rejected by the experimental binding. |
| Offline drafts | The existing bounded SC-05C outbox scopes pending edits to the account, backend and document. A Web Lock allows one open workspace tab per scope within a browser origin. Pending edits are replayed against stable source identities. Conflicting or sealed-generation work stays available through explicit download and discard controls. Storage-limit messages appear in a live alert. |
| Migration | Owners can request migration from a synchronized legacy Document or Quick Note with a confirmation and a retryable request ID. The original checkpoint stays in history, and locally retained legacy drafts remain downloadable for reconciliation. |
| History | The regular dialog supports named snapshots and sealed-generation previews. Owner restoration checks the exact live fence, starts a new generation, and preserves the displaced checkpoint. Connected users reattach automatically. |
| Metadata | Anchored title and tag writes use the authenticated document endpoint and require connectivity. Body commands continue using the existing authority. |

The API and WebSocket gate requires `NODE_ENV=development` or `NODE_ENV=test` and `COHERENCE_EXPERIMENTAL_AUTHORITY=1`. The owner migration control additionally requires `COHERENCE_EXPERIMENTAL_MIGRATION=1`. The client also excludes anchored workspace activation in production. The Webpack development client honors PptxGenJS's browser exclusions for two Node-only imports so the full workspace can compile. CSP policy and build verification are unchanged.

## Confirmed integration defects

- React could remount the editor before release of its previous Web Lock. The workspace now sequences lock requests for the same document within each tab. The browser still grants the outbox lock exclusively across tabs.
- Initial legacy metadata and conversion of the title into shared text can arrive in either order. Migration now accepts the known dormant title root when it contains identical plain text. Divergent titles, formatted dormant titles and unknown roots still fail validation. The original update remains in the migration archive.
- The viewer editor blocked native editing, but its ARIA textbox lacked the corresponding read-only state. The client now exposes both native and accessible read-only state.
- The anchored editor had no whitespace rule after the legacy editor unmounted. Chromium inserted a nonbreaking space during ordinary typing. The anchored surface now sets `white-space: pre-wrap`, and the collaboration smoke test asserts exact text across replicas.
- At the end of a text block, TipTap fits the upload and trailing paragraph by replacing the preceding block's closing token. The anchored translator now recognizes this shape when the preceding block is unchanged. It inserts at the sibling boundary and preserves the original block and text anchors after reopening.

## Verification

The Webpack workspace smoke suite passed in Chromium using three synthetic accounts and an isolated PGlite database. It verified Document creation and migration, authenticated editor and viewer sharing, exact directional selections, formatting and selective undo/redo, offline editing with simultaneous peer changes, image upload, snapshot restoration, automatic reattachment, sealed-generation preview and explicit old-draft recovery. It verified Quick Note creation, migration, editing, the persisted body through a separate authenticated API request, reopening, and permanent deletion. Socket paths were checked per document to confirm the legacy-to-authority handoff. The loaded workspace returned enforcing CSP headers.

Twenty targeted model and policy tests passed across CSP and format selection, offline storage, outbox quotas, legacy normalization, and media translation. Client and server TypeScript checks and scoped client lint passed. Previously completed workspace shell and history dialog tests cover the non-rich editor routes and shared controls. The Webpack server emitted a duplicate-Yjs import warning during development. The Chromium test completed without page errors.

## Remaining qualification for SC-06B

- The retained-history and checkpoint ceilings still apply. Destructive compaction needs durable anchor, identity and receipt preservation before it can be enabled.
- Conflicting anchored drafts and legacy drafts require explicit reconciliation. The workspace supplies recovery downloads and never applies a sealed generation's pending commands to a new generation.
- Browser eligibility depends on Web Locks and usable account-scoped storage. Hosted packaging, multi-instance authority and rollout are outside the local qualification.
- Cross-browser, mobile, IME and complex clipboard behavior still need qualification for the regular workspace. Anchored workspace chat relies on its existing REST refresh path.
