import { test, expect, spyOn } from "bun:test";
import { handleApi } from "../src/api";
import { createToken } from "../src/auth";
import { db, uid, now } from "../src/db";
import { timelineDayStart } from "../src/activityRetention";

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

test("opening tomorrow's timeline deletes old activity except the latest three entries", async () => {
  const fixed = Date.UTC(2026, 10, 20, 8);
  const clock = spyOn(Date, "now").mockReturnValue(fixed);
  const owner = uid(), docId = uid(), otherDoc = uid();
  const day = timelineDayStart(fixed);
  try {
    expect(day).toBe(Date.UTC(2026, 10, 19, 18, 30));
    await db.run("INSERT INTO users (id,name,email,created_at) VALUES ($1,'Retention test',$2,$3)", [owner, `${owner}@retention.test`, fixed]);
    for (const id of [docId, otherDoc]) await db.run("INSERT INTO documents (id,owner_id,created_at,updated_at) VALUES ($1,$2,$3,$3)", [id, owner, fixed]);
    for (let i = 0; i < 4; i++) await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) VALUES ($1,$2,$3,$4)", [docId, owner, `Today ${i}`, day + 3_600_000 + i * 1000]);
    for (let i = 0; i < 6; i++) await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) VALUES ($1,$2,$3,$4)", [docId, owner, `Previous ${i}`, day - 1000 - i * 1000]);
    await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) VALUES ($1,$2,'Last week',$3)", [docId, owner, day - 7 * 86_400_000]);
    await db.run("INSERT INTO activity (doc_id,user_id,action,created_at) SELECT $1,$2,'Other document',$3 FROM generate_series(1,4)", [otherDoc, owner, day - 1000]);
    const get = async () => {
      const url = new URL(`http://localhost:4000/api/docs/${docId}/activity`);
      const response = await handleApi(new Request(url.toString(), { headers: { Authorization: `Bearer ${createToken(owner, 0)}` } }), url);
      expect(response.status).toBe(200);
      return await response.json() as { activity: { text: string; at: number }[]; dayStart: number; hasMore: boolean };
    };
    const current = await get();
    expect(current.dayStart).toBe(day);
    expect(current.activity).toHaveLength(7);
    expect(current.activity.filter((entry) => entry.at < day).map((entry) => entry.text)).toEqual(["Previous 0", "Previous 1", "Previous 2"]);
    expect(await db.get("SELECT action FROM activity WHERE doc_id = $1 AND action = 'Last week'", [docId])).toBeNull();
    expect((await db.query("SELECT id FROM activity WHERE doc_id = $1", [otherDoc])).length).toBe(4);
    clock.mockReturnValue(fixed + 86_400_000);
    const next = await get();
    expect(next.activity.map((entry) => entry.text)).toEqual(["Today 3", "Today 2", "Today 1"]);
    expect(next.hasMore).toBe(false);
    expect((await db.query("SELECT id FROM activity WHERE doc_id = $1", [docId])).length).toBe(3);
    expect((await get()).activity).toEqual(next.activity);
  } finally {
    clock.mockRestore();
    await db.run("DELETE FROM documents WHERE id IN ($1,$2)", [docId, otherDoc]);
  }
});
