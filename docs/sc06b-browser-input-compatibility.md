# SC-06B browser and input compatibility

## Verdict

**CONDITIONAL PASS.** The regular workspace passed the targeted editing, persistence, and draft-recovery checks for experimental Documents and Quick Notes. Physical IME and mobile input, Windows WebKit inline media, and cold loading from an installed service worker remain qualification gaps.

## Scope

The regular workspace fixture ran Next.js in Webpack development mode on Windows with enforcing CSP, an isolated PGlite database, and synthetic accounts. Authority and migration required their explicit development/test flags. Local fixture documents used the normal workspace creation and conversion flows. The client production gate and the default-off server gates are in force.

The tests used a separate authenticated context per engine. They checked exact text and structure in each editor, fetched the durable authority checkpoint independently, and compared the decoded rich document with the replicas. The cross-container cases also resolved an original right-side text anchor after replacement, deletion, and undo. The Unicode and offline cases checked the document API's plain-text summary. [Browser harness](../client/test/anchored-input-browser.ts)

## Compatibility matrix

Playwright 1.65.1 used the following desktop engines.

| Check | Chromium 159.0.8154.6 | Firefox 159.0 | WebKit 27.2 |
| --- | --- | --- | --- |
| Unicode across concurrent writers | Pass, CJK and a decomposed accent | Pass, emoji with a skin-tone modifier and joiner | Pass, Arabic right-to-left text |
| Composition during a committed peer edit | Pass via Chromium's IME protocol, including cancellation and selective undo/redo | Pass with simulated composition events | Pass with simulated composition events |
| Paragraph-to-quote selection, native copy, replacement, deletion, and undo | Pass | Pass | Pass |
| Two-paragraph formatted paste and keyboard copy/cut | Pass | Pass | Pass |
| Forward/backward remote selection and selective undo/redo after a peer edit | Pass | Pass | Pass |
| Nested rich paste and external image paste | Explicit rejection with selection and durable checkpoint retained | Same | Same |
| IndexedDB, localStorage, sessionStorage, and competing-tab Web Lock | Pass | Pass | Pass |
| Offline reload, peer edit during the outage, and reconnection | Pass with shell supplied | Pass with shell supplied | Pass with shell supplied |
| Cold tab with copied pending draft and unverified session | Pass, editor and draft download withheld | Pass, editor and draft download withheld | Pass, editor and draft download withheld |
| Authenticated image rendering and attachment download | Prior reported pass | Prior reported pass | Prior reported pass |
| Inline PCM WAV audio | Playback passed | Playback passed | Protected inline playback limited by the Windows engine |
| Inline VP8 WebM video | Playback passed | Playback passed | Protected inline playback limited by the Windows engine |
| Simulated mobile viewport and formatting toolbar | Prior reported pass on Pixel 7 preset | Desktop engine only | Prior reported pass on iPhone 13 preset |
| Duplicate Yjs import warning | Absent in browser console | Absent in browser console | Absent in browser console |

## Confirmed defects and fixes

- WebKit's native replacement expanded a paragraph-to-quote edit beyond the selected range and introduced italic styling on the untouched suffix. The anchored binding uses the editor transaction when a trusted, cancelable text input reports the exact selection across containers. The existing fitted-step fallback still requires exact equivalence. Deletion and replacement preserve the original left block and right-side text identities. [Editor binding](../client/test/prototypes/sc04d/slice-editor.ts) · [Step translation](../client/test/prototypes/sc04d/slice-steps.ts)
- The authority could reject a legitimate cross-container replacement or multi-paragraph rich paste after canonical journal serialization reordered source descriptor keys. The layout guard now compares the ordered source IDs and both Yjs cuts on each slice. The regression test replays the durable journal, checks both marks and the original suffix anchor, and verifies that undo restores the same anchor. [Layout guard](../client/test/prototypes/sc04d/anchored-slices.ts) · [Regression test](../client/test/prototypes/sc04d/slice-integration.test.ts)
- During composition, intervening renders and many preedit updates could interfere with the authored range. The carried-forward composition fix keeps the original outbox base during preedit and combines updates to provisional text. Cancellation left the checkpoint byte-for-byte unchanged. The Chromium commit added one durable revision after the peer commit. [Editor binding](../client/test/prototypes/sc04d/slice-editor.ts) · [Workspace session](../client/src/lib/anchored/session.ts)
- Webpack development could initialize the same SSR Yjs bundle twice after route compilation. The existing development fix uses Node's shared package cache for SSR. The targeted workspace runs showed no duplicate import in the frontend process output or browser consoles. [Next.js configuration](../client/next.config.ts)
- The carried-forward media fixes keep the source identities of an empty trailing paragraph when inserting media and use the existing audio player. Attachment cards request a download through the authorized endpoint. The logo uses its displayed dimensions to avoid widening narrow viewports before the SVG loads. [Rich editor](../client/src/components/workspace/RichEditor.tsx) · [Media views](../client/src/lib/richMedia.ts) · [Logo](../client/src/components/common/CoherenceLogo.tsx)

## Verification

| Check | Result |
| --- | --- |
| Focused Playwright runs | Passed the editing, storage, and recovery scenarios above across all three engines. The media controls separately exercised the Windows WebKit limitation. Image, attachment, and simulated mobile outcomes use the interrupted session's reported evidence. |
| Client model and policy tests | 30 passed across slice integration, outbox, workspace format selection, offline storage, and CSP. |
| Isolated server command authority and offline authorship | Both PGlite cases passed. The command authority test passed in isolation after an earlier fixture startup timeout. The optional native PostgreSQL case was skipped. |
| TypeScript | Client and server passed `tsc --noEmit`. |
| Lint | Scoped client ESLint passed with zero warnings, including the targeted browser fixture and anchored binding files. |

From `client/`, run `node node_modules/tsx/dist/cli.mjs test/anchored-input-browser.ts`. Set `SC06B_CASES` to a case-name regular expression for a targeted run. The Windows sandbox blocked the installed Firefox at launch. The three-engine runs used the installed engines outside that sandbox.

## Qualification boundaries

- On Windows Playwright WebKit, media-element range requests for WAV and WebM omitted the same-origin session cookie in an independent HTTP control and received a 401. A normal browser fetch sent the cookie and received the bytes. The playback clock advanced for both public HTTP samples. The WAV also failed to play from data and Blob URLs on that build. The authenticated workspace API served exact media bytes with a 200 and honored a range request with a 206. Its anonymous request returned 401. Authorized download responses retained the bytes and attachment disposition.
- Chromium's protocol exercises the browser composition pipeline. Firefox and WebKit used DOM composition simulation, and the rich paste tests used synthetic clipboard payloads. Physical mobile keyboards, touch selection handles, operating-system clipboard integration, and device Safari media playback remain open.
- The offline fixtures kept the public shell available during API failure. The trusted tab reopened its pending draft and merged a separately persisted peer edit on reconnect. A cold context with the copied pending outbox and no tab trust withheld the draft. Fully disconnected navigation from a real installed service-worker cache requires an eligible hosted experimental environment.
- Nested rich HTML and external media HTML remain outside the qualified paste subset. The tests require an explicit error and an unchanged document, selection, revision, and digest for these payloads.
- Hosted packaging, multi-instance authority, and destructive compaction remain separate qualification work.

## SC-06C readiness

**Ready to begin SC-06C within the existing opt-in development/test scope.** Real-device input, hosted offline startup, and authenticated inline media on affected WebKit builds remain open for broader qualification. SC-06C implementation remains unstarted.
