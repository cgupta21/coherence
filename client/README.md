# Coherence — client

Next.js app. See the repository README for how to run the whole project.

Inter and Sora are loaded from committed WOFF2 files with `next/font/local`.
Builds no longer need Google Fonts retrieval after dependencies are installed.
Preserve the public license notices when packaging the application; see
[font inputs and verification](../docs/fonts.md).

See [project status and accurate product behavior](../docs/product-accuracy.md)
for storage, offline/media, authorization, export and operator-contact limitations.
The browser readiness check uses `/api/health` with a five-second deadline and
explicit retry. Sign-in labels support password-manager autocomplete; errors
remain visible and credential requests terminate after a bounded deadline.

See [the collaboration audit](../docs/collaboration.md) for the Yjs architecture,
live presence, offline recovery and deployment requirements. `bun run test:browser`
tests ten isolated browser sessions against the real app and a temporary backend.
It uses installed Windows Chrome/Edge, Playwright Chromium, or the test-only
`PLAYWRIGHT_EXECUTABLE_PATH` override. Run it separately from production builds.

```bash
cp .env.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:4000
bun install
bun run dev                  # http://localhost:3000
```

## Chat and mentions

Open the existing **Chat** tab in the right panel. Chat is available for
documents, notes, code workspaces, spreadsheets, and presentations.

Type `@` in a chat message to choose a member by name or username. Suggestions
stay inside the composer and long usernames wrap. Enter chooses a suggestion;
Enter sends the message after selection, and Shift+Enter adds a line break.
Mention suggestions are also available when editing a message.

All members, including viewers, can chat without changing document content.
Offline chat messages are queued and sent on reconnect. The document header
has no duplicate Chat button, and the Mentions bar and notification inbox are
not displayed. Mention suggestions and highlighting remain inside chat.

Verification: `bun run test:mentions` and `bun run test:sync`.

## Sync timeline

The collaborators panel shows all of today's loaded activity and the three
most recent entries from earlier days. At midnight in India, yesterday's long
timeline reduces to those three entries, including when the page stays open.
Scroll down and choose **Load older activity** to fetch more of today's history.
Verification: `bun run test:timeline`.
