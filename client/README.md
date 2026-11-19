# Coherence — client

Next.js app. See the repository README for how to run the whole project.

```bash
cp .env.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:4000
bun install
bun run dev                  # http://localhost:3000
```

## Chat and mentions

Open **Chat** from the document header or right panel. Chat is available for
documents, notes, code workspaces, spreadsheets, and presentations.

Type `@` in a chat message to choose a member by name or username. Suggestions
stay inside the composer and long usernames wrap. Enter chooses a suggestion;
Enter sends the message after selection, and Shift+Enter adds a line break.
Mention suggestions are also available when editing a message.

The workspace **Mentions** inbox keeps unread chat notifications across
sessions. Clicking one opens the matching document's Chat panel and displays
the exact mentioned message, including older messages outside loaded history.
All members, including viewers, can chat without changing document content.
Offline chat messages are queued and sent on reconnect. The separate Comments
panel and selected-text discussion highlights have been removed.

Verification: `bun run test:mentions` and `bun run test:sync`.
