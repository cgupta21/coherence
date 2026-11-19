# Coherence — client

Next.js app. See the repository README for how to run the whole project.

```bash
cp .env.example .env.local   # NEXT_PUBLIC_API_URL=http://localhost:4000
bun install
bun run dev                  # http://localhost:3000
```

## Comments and mentions

Open a document or note, select text, and choose **Comment on selection**. The
highlight follows that text as collaborators edit; clicking it opens its
discussion. The **Comments** button also supports general document comments,
including code workspaces, spreadsheets, and presentations.

Type `@` in a comment or reply to choose a member by name or username. Members
can reply, resolve discussions, filter resolved discussions, and reopen them.
The workspace **Mentions** inbox keeps unread notifications across sessions;
clicking a notification opens its document and discussion. All members,
including viewers, can discuss a document without changing its content.

Posting comments and updating discussions requires a connection. Failed posts
keep the draft for retry. Discussions update through the document WebSocket,
with polling on reconnect; the inbox also checks mentions from other documents.

Verification: `bun run test:discussions` and `bun run test:sync`.
