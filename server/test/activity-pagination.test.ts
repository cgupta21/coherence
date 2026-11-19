import { test, expect } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, uid, now } from "../src/db";

test("activity history paginates past the old limit without skipping equal-time entries", async () => {
  const owner = uid(), stranger = uid(), docId = uid(), at = now();
  for (const id of [owner, stranger]) await db.run("INSERT INTO users (id,name,email,created_at) VALUES ($1,'Activity test',$2,$3)", [id, `${id}@activity.test`, at]);
  await db.run("INSERT INTO documents (id,owner_id,created_at,updated_at) VALUES ($1,$2,$3,$3)", [docId, owner, at]);
  await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) SELECT $1,$2,'Event ' || n,$3 FROM generate_series(1,63) n ORDER BY n", [docId, owner, at]);
  const request = async (query = "", userId = owner) => {
    const url = new URL(`http://localhost:4000/api/docs/${docId}/activity${query}`);
    const response = await handleApi(new Request(url.toString(), { headers: { Authorization: `Bearer ${createToken(userId, 0)}` } }), url);
    return { status: response.status, data: await response.json() as { activity: { id: number; text: string; at: number }[]; hasMore: boolean } };
  };
  const first = await request();
  expect(first.status).toBe(200); expect(first.data.activity).toHaveLength(50); expect(first.data.hasMore).toBe(true);
  expect(first.data.activity[0].text).toBe("Event 63"); expect(first.data.activity.at(-1)?.text).toBe("Event 14");
  await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) VALUES ($1,$2,'New event',$3)", [docId, owner, at]);
  const second = await request(`?before=${first.data.activity.at(-1)!.id}`);
  expect(second.data.activity).toHaveLength(13); expect(second.data.hasMore).toBe(false);
  expect(second.data.activity[0].text).toBe("Event 13"); expect(second.data.activity.at(-1)?.text).toBe("Event 1");
  expect(new Set([...first.data.activity, ...second.data.activity].map((entry) => entry.id)).size).toBe(63);
  expect((await request("?limit=10")).data.activity).toHaveLength(10);
  expect((await request("", stranger)).status).toBe(404);
  expect((await request("?before=invalid")).status).toBe(400);
  expect((await request("?limit=101")).status).toBe(400);
  await db.run("DELETE FROM documents WHERE id = $1", [docId]);
});
