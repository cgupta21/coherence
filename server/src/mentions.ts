import { db } from "./db";

export interface ChatMember { userId: string; name: string; email: string; username: string }
export async function chatMembers(docId: string): Promise<ChatMember[]> {
  const rows = await db.query<ChatMember>(`SELECT u.id AS "userId", u.name, u.email FROM users u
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
export async function chatMentionIds(docId: string, text: string, author: string) {
  const handles = new Set([...text.matchAll(/(?:^|[^\w@])@([a-z0-9_]+)/gi)].map((match) => match[1].toLowerCase()));
  return (await chatMembers(docId)).filter((member) => member.userId !== author && handles.has(member.username)).map((member) => member.userId);
}

/** The enclosing CTE commits the chat message and its notifications together. */
export const chatNotificationInsert = (timeParameter: "$2" | "$5") => `
  INSERT INTO chat_mention_notifications (id, user_id, doc_id, message_id, actor_id, created_at)
  SELECT 'chat:' || m.id || ':' || recipient, recipient, m.doc_id, m.id, m.user_id, ${timeParameter}
  FROM changed_messages m CROSS JOIN jsonb_array_elements_text(m.mentions) recipient ON CONFLICT DO NOTHING`;

export const visibleChatMention = `n.user_id = $1 AND d.deleted_at IS NULL AND m.deleted_at IS NULL
  AND m.mentions @> jsonb_build_array(n.user_id) AND (d.owner_id = $1 OR EXISTS
  (SELECT 1 FROM document_collaborators c WHERE c.doc_id = d.id AND c.user_id = $1))`;
