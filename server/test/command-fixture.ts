import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";

const data = process.env.PGLITE_DATA_DIR;
const native = process.env.TEST_DATABASE_URL ? new URL(process.env.TEST_DATABASE_URL) : undefined;
if (process.env.NODE_ENV !== "test" || !data || !basename(resolve(data)).startsWith("coherence-sc05a-") ||
    dirname(resolve(data)) !== resolve(tmpdir()) || process.env.DATABASE_URL ||
    (native && (!["realtime", "offline-inspect"].includes(process.argv[2]) || native.protocol !== "postgresql:" || native.hostname !== "127.0.0.1" ||
      !/^\/coherence_sc05b_[a-z0-9_]+$/.test(native.pathname)))) {
  throw new Error("Use a disposable local command-authority database");
}
const { db, closeDatabase } = await import("../src/db");
const password = "synthetic-phase05-pass";
const docId = "sc05a-document";
try {
  if (process.argv[2] === "offline-inspect") {
    const [state] = await db.query(`SELECT
      (SELECT COUNT(*) FROM document_offline_authorship WHERE doc_id = 'sc05b-doc-5') AS authored,
      (SELECT COUNT(*) FROM document_offline_authorship WHERE doc_id = 'sc05b-doc-5' AND writer_id = $1) AS writer_authored,
      (SELECT COUNT(*) FROM document_command_heads WHERE doc_id = 'sc05b-doc-5') AS heads`, [process.argv[3]]);
    console.log(JSON.stringify(state));
  } else if (process.argv[2] === "inspect") {
    const [state] = await db.query(`SELECT
      (SELECT COUNT(*) FROM document_command_entries WHERE doc_id = $1) AS entries,
      (SELECT COUNT(*) FROM document_command_receipts WHERE doc_id = $1) AS receipts,
      (SELECT COUNT(*) FROM document_command_archives WHERE doc_id = $1) AS archives,
      (SELECT COUNT(*) FROM document_command_archives WHERE doc_id = $1 AND base_digest <> digest) AS changed_archives,
      (SELECT COUNT(*) FROM document_command_writers WHERE user_id = 'fixture-editor') AS erased_writer_rows,
      (SELECT COUNT(*) FROM document_command_heads WHERE doc_id = $1) AS heads,
      (SELECT COUNT(*) FROM erased_document_ids WHERE id = $1) AS tombstones`, [docId]);
    console.log(JSON.stringify(state));
  } else if (process.argv[2] === "seed" || process.argv[2] === "realtime") {
    const { loadAuthorityCompiler } = await import("../src/authorityCompiler");
    const { seedAnchoredCheckpoint } = await loadAuthorityCompiler() as { seedAnchoredCheckpoint(
      root: { id: string; type: string; slices: { source: string; start: null; end: null }[] }[],
      content: Record<string, string>): Uint8Array };
    const update = Buffer.from(seedAnchoredCheckpoint([
      { id: "a", type: "paragraph", slices: [{ source: "a", start: null, end: null }] },
      { id: "b", type: "paragraph", slices: [{ source: "b", start: null, end: null }] },
    ], { a: "Alpha", b: "Bravo" }));
    const digest = createHash("sha256").update(update).digest("hex");
    const hash = await Bun.password.hash(password);
    if (process.argv[2] === "realtime") {
      await db.transaction(async query => {
        const users = Array.from({ length: 10 }, (_, i) => "matrix-user-" + i);
        for (const user of users) await query("INSERT INTO users(id,name,email,password_hash,created_at) VALUES ($1,$2,$3,$4,0)",
          [user, user, user + "@example.test", hash]);
        for (const category of ["doc", "note"]) for (const count of [2, 5, 10]) {
          const id = "sc05b-" + category + "-" + count;
          await query(`INSERT INTO documents(id,owner_id,category,title,content_format,document_state,content_text,word_count,created_at,updated_at)
            VALUES ($1,$2,$3,'Synthetic realtime','anchored-slices/1',$4,'Alpha'||CHR(10)||'Bravo',2,0,0)`,
          [id, users[0], category, update]);
          await query(`INSERT INTO document_command_heads(doc_id,generation,revision,digest,base_digest,base_state)
            VALUES ($1,$2,0,$3,$3,$4)`, [id, id + "-generation", digest, update]);
          for (const user of users.slice(1, count)) await query(`INSERT INTO document_collaborators(doc_id,user_id,role,created_at)
            VALUES ($1,$2,'editor',0)`, [id, user]);
          await query(`INSERT INTO media(id,doc_id,name,mime,size,data,created_by,created_at)
            VALUES ($1,$2,'Synthetic attachment','text/plain',1,$3,$4,0)`, [
            "11b44031-7c07-4716-a21e-74b4266" + (category === "doc" ? "d" : "e") + String(count).padStart(4, "0"),
            id, Buffer.from("a"), users[0],
          ]);
        }
        await query(`CREATE FUNCTION synthetic_fail_receipt() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN
            IF NEW.request_id = 'rollback-fixture' THEN RAISE EXCEPTION 'synthetic receipt failure'; END IF;
            RETURN NEW;
          END; $$`);
        await query(`CREATE TRIGGER synthetic_fail_receipt BEFORE INSERT ON document_command_receipts
          FOR EACH ROW EXECUTE FUNCTION synthetic_fail_receipt()`);
      });
    } else {
    await db.transaction(async query => {
      for (const role of ["owner", "editor", "viewer", "outsider"]) {
        await query("INSERT INTO users(id,name,email,password_hash,created_at) VALUES ($1,$2,$3,$4,0)",
          ["fixture-" + role, role, role + "@example.test", hash]);
      }
      for (const [id, owner] of [[docId, "fixture-owner"], ["sc05a-separate", "fixture-outsider"]]) {
        await query(`INSERT INTO documents(id,owner_id,category,title,content_format,document_state,content_text,word_count,created_at,updated_at)
          VALUES ($1,$2,'note','Synthetic note','anchored-slices/1',$3,'Alpha'||CHR(10)||'Bravo',2,0,0)`, [id, owner, update]);
        await query(`INSERT INTO document_command_heads(doc_id,generation,revision,digest,base_digest,base_state)
          VALUES ($1,$2,0,$3,$3,$4)`, [id, id + "-generation", digest, update]);
      }
      await query("INSERT INTO documents(id,owner_id,created_at,updated_at) VALUES ('sc05a-legacy','fixture-owner',0,0)");
      const blank = Buffer.from([0, 0]);
      const blankDigest = createHash("sha256").update(blank).digest("hex");
      await query(`INSERT INTO documents(id,owner_id,created_at,updated_at,content_format,document_state)
        VALUES ('sc05a-invalid','fixture-owner',0,0,'anchored-slices/1',$1)`, [blank]);
      await query(`INSERT INTO document_command_heads(doc_id,generation,revision,digest,base_digest,base_state)
        VALUES ('sc05a-invalid','invalid-generation',0,$1,$1,$2)`, [blankDigest, blank]);
      await query(`INSERT INTO document_collaborators(doc_id,user_id,role,created_at)
        VALUES ($1,'fixture-editor','editor',0),($1,'fixture-viewer','viewer',0),
          ('sc05a-separate','fixture-owner','editor',0)`, [docId]);
      for (const [id, parent, owner] of [
        ["11b44031-7c07-4716-a21e-74b426634ac1", docId, "fixture-owner"],
        ["11b44031-7c07-4716-a21e-74b426634ac2", "sc05a-separate", "fixture-outsider"],
      ]) {
        await query(`INSERT INTO media(id,doc_id,name,mime,size,data,created_by,created_at)
          VALUES ($1,$2,'Synthetic image','image/png',1,$3,$4,0)`, [id, parent, Buffer.from([1]), owner]);
      }
      await query(`CREATE FUNCTION synthetic_fail_receipt() RETURNS trigger
        LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.request_id = 'rollback-fixture' THEN RAISE EXCEPTION 'synthetic receipt failure'; END IF;
          RETURN NEW;
        END; $$`);
      await query(`CREATE TRIGGER synthetic_fail_receipt BEFORE INSERT ON document_command_receipts
        FOR EACH ROW EXECUTE FUNCTION synthetic_fail_receipt()`);
    });
    }
  } else throw new Error("Unknown fixture action");
} finally { await closeDatabase(); }
