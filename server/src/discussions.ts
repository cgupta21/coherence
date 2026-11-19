import { db, now, uid } from "./db";
import { roleFor } from "./auth";
import { broadcastDiscussion } from "./sync";

type Context = { user: { id: string; name: string } | null; params: string[]; body: Record<string, unknown>; url: URL };
type Register = (method: string, path: string, auth: boolean, handler: (ctx: Context) => Promise<unknown>) => unknown;
type Member = { userId: string; name: string; email: string; username: string };
type Thread = { id: string; docId: string; userId: string; quote: string; anchor: unknown; createdAt: number; resolvedAt: number | null; resolvedBy: string | null };

export async function discussionMembers(docId: string): Promise<Member[]> {
  const rows = await db.query<Member>(`SELECT u.id AS "userId", u.name, u.email FROM users u
    WHERE u.id IN (SELECT owner_id FROM documents WHERE id = $1 UNION SELECT user_id FROM document_collaborators WHERE doc_id = $1)
    ORDER BY u.id`, [docId]);
  const bases = rows.map((row) => row.email.split("@")[0].toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 40) || "member");
  const used = new Set<string>();
  return rows.map((row, i) => {
    let username = bases.filter((base) => base === bases[i]).length > 1 ? `${bases[i]}_${row.userId.replace(/-/g, "")}` : bases[i];
    while (used.has(username)) username += "_";
    used.add(username);
    return { ...row, username };
  });
}

const THREAD_SELECT = `SELECT id, doc_id AS "docId", user_id AS "userId", quote, anchor,
  created_at AS "createdAt", resolved_at AS "resolvedAt", resolved_by AS "resolvedBy" FROM discussion_threads`;
const MESSAGE_SELECT = `SELECT m.id, m.thread_id AS "threadId", m.user_id AS "userId", u.name AS "userName",
  m.body, m.mentions, m.created_at AS "createdAt" FROM discussion_messages m JOIN users u ON u.id = m.user_id`;

export function registerDiscussionRoutes(route: Register, error: (status: number, message: string) => Error,
  rateLimit: (id: string) => void) {
  const access = async (docId: string, userId: string) => {
    const doc = await db.get<{ deleted_at: number | null }>("SELECT deleted_at FROM documents WHERE id = $1", [docId]);
    if (!doc || doc.deleted_at || !await roleFor(docId, userId)) throw error(404, "Document not found");
  };
  const thread = async (docId: string, id: string) => {
    const value = await db.get<Thread>(`${THREAD_SELECT} WHERE id = $1 AND doc_id = $2`, [id, docId]);
    if (!value) throw error(404, "Discussion not found");
    return value;
  };
  const messages = (id: string) => db.query(`${MESSAGE_SELECT} WHERE m.thread_id = $1 ORDER BY m.created_at, m.id`, [id]);
  const bodyText = (value: unknown) => {
    if (typeof value !== "string" || !value.trim() || value.length > 5000) throw error(400, "Comments must contain 1–5000 characters");
    return value.trim();
  };
  const identifier = (value: unknown) => {
    if (value === undefined) return uid();
    if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{8,64}$/.test(value)) throw error(400, "Invalid comment ID");
    return value;
  };
  const mentions = async (docId: string, body: string, author: string) => {
    const handles = new Set([...body.matchAll(/(?:^|[^\w@])@([a-z0-9_]+)/gi)].map((match) => match[1].toLowerCase()));
    return (await discussionMembers(docId)).filter((member) => member.userId !== author && handles.has(member.username)).map((member) => member.userId);
  };
  const validAnchor = (value: unknown) => {
    if (value == null) return null;
    if (typeof value !== "object" || JSON.stringify(value).length > 4096) throw error(400, "Invalid text selection");
    const anchor = value as Record<string, unknown>;
    if (anchor.kind !== "rich") throw error(400, "Invalid text selection");
    for (const key of ["start", "end"]) {
      const pos = anchor[key] as Record<string, unknown> | undefined;
      if (!pos || typeof pos !== "object") throw error(400, "Invalid text selection");
      if (pos.tname !== undefined && typeof pos.tname !== "string") throw error(400, "Invalid text selection");
      if (pos.assoc !== undefined && (!Number.isSafeInteger(pos.assoc) || Math.abs(pos.assoc as number) > 1)) throw error(400, "Invalid text selection");
      for (const part of ["type", "item"]) if (pos[part] != null) {
        const id = pos[part] as Record<string, unknown>;
        if (!Number.isSafeInteger(id.client) || !Number.isSafeInteger(id.clock) || (id.client as number) < 0 || (id.clock as number) < 0) throw error(400, "Invalid text selection");
      }
      if (pos.tname === undefined && pos.type == null) throw error(400, "Invalid text selection");
    }
    return value;
  };
  // A single statement commits the message and its notifications together.
  const notificationInsert = `INSERT INTO mention_notifications (id, user_id, doc_id, thread_id, message_id, actor_id, created_at)
    SELECT m.id || ':' || recipient, recipient, $2, m.thread_id, m.id, $3, $5
    FROM inserted_message m CROSS JOIN jsonb_array_elements_text(m.mentions) recipient ON CONFLICT DO NOTHING`;

  route("GET", "/api/docs/:id/discussions", true, async ({ user, params, url }) => {
    await access(params[0], user!.id);
    const before = url.searchParams.get("before");
    const cursor = before ? await thread(params[0], before) : null;
    const rows = await db.query<Thread>(`${THREAD_SELECT} WHERE doc_id = $1
      AND ($2::bigint IS NULL OR (created_at, id) < ($2, $3)) ORDER BY created_at DESC, id DESC LIMIT 101`, [params[0], cursor?.createdAt ?? null, cursor?.id ?? ""]);
    const threads = await Promise.all(rows.slice(0, 100).map(async (row) => ({ ...row, messages: await messages(row.id) })));
    return { threads, hasMore: rows.length > 100, members: await discussionMembers(params[0]) };
  });
  route("GET", "/api/docs/:id/discussions/:tid", true, async ({ user, params }) => {
    await access(params[0], user!.id);
    const value = await thread(params[0], params[1]);
    return { thread: { ...value, messages: await messages(value.id) } };
  });
  route("POST", "/api/docs/:id/discussions", true, async ({ user, params, body }) => {
    await access(params[0], user!.id); rateLimit(user!.id);
    const text = bodyText(body.body), id = identifier(body.id), t = now();
    const anchor = validAnchor(body.anchor);
    const quote = typeof body.quote === "string" ? body.quote.slice(0, 1000) : "";
    if (anchor && !quote) throw error(400, "Selected text is missing");
    const existing = await db.get<Thread>(`${THREAD_SELECT} WHERE id = $1`, [id]);
    if (existing && (existing.docId !== params[0] || existing.userId !== user!.id)) throw error(409, "Comment ID already exists");
    const ids = await mentions(params[0], text, user!.id);
    await db.run(`WITH inserted_thread AS (
      INSERT INTO discussion_threads (id, doc_id, user_id, created_at, quote, anchor) VALUES ($1, $2, $3, $5, $7, $8::jsonb)
      ON CONFLICT DO NOTHING RETURNING id), inserted_message AS (
      INSERT INTO discussion_messages (id, thread_id, user_id, body, created_at, mentions)
      SELECT $1, id, $3, $4, $5, $6::jsonb FROM inserted_thread RETURNING *) ${notificationInsert}`,
      [id, params[0], user!.id, text, t, JSON.stringify(ids), quote, anchor ? JSON.stringify(anchor) : null]);
    const saved = await thread(params[0], id);
    if (saved.userId !== user!.id) throw error(409, "Comment ID already exists");
    broadcastDiscussion(params[0], id);
    return { thread: { ...saved, messages: await messages(id) } };
  });
  route("POST", "/api/docs/:id/discussions/:tid/replies", true, async ({ user, params, body }) => {
    await access(params[0], user!.id); rateLimit(user!.id);
    await thread(params[0], params[1]);
    const text = bodyText(body.body), id = identifier(body.id), t = now();
    const ids = await mentions(params[0], text, user!.id);
    const existing = await db.get<{ user_id: string; thread_id: string }>("SELECT user_id, thread_id FROM discussion_messages WHERE id = $1", [id]);
    if (existing && (existing.user_id !== user!.id || existing.thread_id !== params[1])) throw error(409, "Comment ID already exists");
    await db.run(`WITH inserted_message AS (INSERT INTO discussion_messages (id, thread_id, user_id, body, created_at, mentions)
      SELECT $1, id, $3, $4, $5, $6::jsonb FROM discussion_threads WHERE id = $7 AND doc_id = $2 AND resolved_at IS NULL
      ON CONFLICT DO NOTHING RETURNING *) ${notificationInsert}`, [id, params[0], user!.id, text, t, JSON.stringify(ids), params[1]]);
    const saved = await db.get<{ user_id: string; thread_id: string }>("SELECT user_id, thread_id FROM discussion_messages WHERE id = $1", [id]);
    if (!saved) throw error(409, "Reopen the discussion before replying");
    if (saved.user_id !== user!.id || saved.thread_id !== params[1]) throw error(409, "Comment ID already exists");
    broadcastDiscussion(params[0], params[1]);
    return { thread: { ...await thread(params[0], params[1]), messages: await messages(params[1]) } };
  });
  route("PATCH", "/api/docs/:id/discussions/:tid", true, async ({ user, params, body }) => {
    await access(params[0], user!.id); rateLimit(user!.id);
    if (typeof body.resolved !== "boolean") throw error(400, "Choose whether to resolve the discussion");
    await thread(params[0], params[1]);
    await db.run("UPDATE discussion_threads SET resolved_at = $1, resolved_by = $2 WHERE id = $3 AND doc_id = $4",
      [body.resolved ? now() : null, body.resolved ? user!.id : null, params[1], params[0]]);
    broadcastDiscussion(params[0], params[1]);
    return { thread: { ...await thread(params[0], params[1]), messages: await messages(params[1]) } };
  });
  const visible = `n.user_id = $1 AND d.deleted_at IS NULL AND (d.owner_id = $1 OR EXISTS
    (SELECT 1 FROM document_collaborators c WHERE c.doc_id = d.id AND c.user_id = $1))`;
  route("GET", "/api/notifications", true, async ({ user, url }) => {
    const before = url.searchParams.get("before");
    const cursor = before ? await db.get<{ created_at: number; id: string }>("SELECT created_at, id FROM mention_notifications WHERE id = $1 AND user_id = $2", [before, user!.id]) : null;
    if (before && !cursor) throw error(404, "Notification not found");
    const rows = await db.query(`SELECT n.id, n.doc_id AS "docId", n.thread_id AS "threadId", n.created_at AS "createdAt", n.read_at AS "readAt",
      u.name AS "actorName", d.title AS "docTitle", m.body FROM mention_notifications n JOIN documents d ON d.id = n.doc_id
      JOIN users u ON u.id = n.actor_id JOIN discussion_messages m ON m.id = n.message_id
      WHERE ${visible} AND ($2::bigint IS NULL OR (n.created_at, n.id) < ($2, $3)) ORDER BY n.created_at DESC, n.id DESC LIMIT 51`, [user!.id, cursor?.created_at ?? null, cursor?.id ?? ""]);
    const count = await db.get<{ count: number }>(`SELECT COUNT(*)::int AS count FROM mention_notifications n JOIN documents d ON d.id = n.doc_id WHERE ${visible} AND n.read_at IS NULL`, [user!.id]);
    return { notifications: rows.slice(0, 50), hasMore: rows.length > 50, unreadCount: count?.count ?? 0 };
  });
  route("POST", "/api/notifications/read", true, async ({ user, body }) => {
    if (body.id !== undefined && typeof body.id !== "string") throw error(400, "Invalid notification");
    await db.run("UPDATE mention_notifications SET read_at = $1 WHERE user_id = $2 AND ($3::text IS NULL OR id = $3)", [now(), user!.id, body.id ?? null]);
    return { ok: true };
  });
}
