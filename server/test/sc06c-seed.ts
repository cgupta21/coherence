import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cohorts, loadId, loadPassword, loadTitle, loadUser, seedRows } from "./sc06c-workload";

const target = new URL(process.env.TEST_DATABASE_URL ?? "");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL || "", "");
assert.equal(target.protocol, "postgresql:");
assert.equal(target.hostname, "127.0.0.1");
assert.match(target.pathname, /^\/coherence_sc06c_[a-z0-9_]+$/);
const { db, closeDatabase } = await import("../src/db");
const { loadAuthorityCompiler } = await import("../src/authorityCompiler");

try {
  const { seedAnchoredCheckpoint } = await loadAuthorityCompiler() as {
    seedAnchoredCheckpoint(root: unknown[], content: Record<string, string>): Uint8Array;
  };
  const hash = await Bun.password.hash(loadPassword);
  await db.transaction(async query => {
    for (let i = 0; i < 10; i++) {
      const user = loadUser(i);
      await query("INSERT INTO users(id,name,email,password_hash,created_at) VALUES ($1,$1,$2,$3,0)",
        [user, user + "@example.test", hash]);
    }
    for (const count of cohorts) for (const kind of ["doc", "note"] as const) {
      const rows = seedRows(kind, count);
      const content = Object.fromEntries(rows.map((line, index) => ["p" + index, line]));
      const root = Object.keys(content).map(id => ({ id, type: "paragraph", slices: [{ source: id, start: null, end: null }] }));
      const update = Buffer.from(seedAnchoredCheckpoint(root, content));
      const id = loadId(kind, count);
      const text = rows.join("\n");
      const digest = createHash("sha256").update(update).digest("hex");
      await query(`INSERT INTO documents(id,owner_id,category,title,content_format,document_state,content_text,word_count,created_at,updated_at)
        VALUES ($1,$2,$3,$4,'anchored-slices/1',$5,$6,$7,0,0)`, [id, loadUser(0), kind, loadTitle(kind, count), update, text, text.split(/\s+/).length]);
      await query(`INSERT INTO document_command_heads(doc_id,generation,revision,digest,base_digest,base_state)
        VALUES ($1,$2,0,$3,$3,$4)`, [id, id + "-initial", digest, update]);
      for (let index = 1; index < count; index++) {
        await query("INSERT INTO document_collaborators(doc_id,user_id,role,created_at) VALUES ($1,$2,'editor',0)", [id, loadUser(index)]);
      }
    }
  });
} finally { await closeDatabase(); }
