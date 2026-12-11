import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import * as Y from "yjs";
import { FRAGMENT, fragmentText, markdownToFragment } from "../src/richText";

const path = process.env.PGLITE_DATA_DIR;
const native = process.env.TEST_DATABASE_URL ? new URL(process.env.TEST_DATABASE_URL) : undefined;
if (process.env.NODE_ENV !== "test" || process.env.DATABASE_URL || !path ||
    dirname(resolve(path)) !== resolve(tmpdir()) || !basename(path).startsWith("coherence-sc05d-") ||
    (native && (native.protocol !== "postgresql:" || native.hostname !== "127.0.0.1" ||
      !/^\/coherence_sc05d_[a-z0-9_]+$/.test(native.pathname)))) throw new Error("Expected an isolated migration fixture");

const { db, closeDatabase } = await import("../src/db");
const image = "31b44031-7c07-4716-a21e-74b426634ac1";
const title = "Original title";
const rawMarkdown = "# Historical heading\n\nSome **bold** and *italic*.\n\n- [x] Finished\n- [ ] Pending";
const caseIds = ["doc-rich", "note-markdown", "note-rich", "doc-markdown", "note-bad", "doc-foreign", "note-foreign", "note-crash"];
function fixture(media = false) {
  const y = new Y.Doc();
  try {
    const fragment = y.getXmlFragment(FRAGMENT);
    y.getMap("meta").set("title", title);
    y.getMap("meta").set("tags", ["legacy", "keep"]);
    markdownToFragment("First **bold** paragraph.\n\n> Nested quote\n> with original text.\n\n- [x] Checked", fragment);
    if (media) {
      const node = new Y.XmlElement("image");
      fragment.push([node]);
      for (const [key, value] of Object.entries({ src: "/api/media/" + image, name: "fixture.png",
        alt: "fixture image", width: 320, size: 1 })) node.setAttribute(key, value as string);
    }
    return { bytes: Buffer.from(Y.encodeStateAsUpdate(y)), text: fragmentText(fragment) };
  } finally { y.destroy(); }
}
try {
  const operation = process.argv[2];
  if (operation === "seed") {
    const password = await Bun.password.hash("synthetic-migration-pass");
    const good = fixture(), withMedia = fixture(true);
    await db.transaction(async query => {
      for (const user of ["owner", "editor", "viewer", "outsider"]) {
        await query("INSERT INTO users(id,name,email,password_hash,created_at) VALUES ($1,$1,$2,$3,0)",
          [user, user + "@example.test", password]);
      }
      for (const name of caseIds) {
        const id = "sc05d-" + name;
        const category = name.startsWith("doc") ? "doc" : "note";
        const rich = name.endsWith("-rich") || name.endsWith("-foreign");
        const source = rich && (name === "doc-rich" || name.endsWith("-foreign")) ? withMedia : good;
        await query(`INSERT INTO documents(id, owner_id, category, title, tags, workspace, document_state, content_text,
          word_count, created_at, updated_at) VALUES ($1,'owner',$2,$3,'["legacy","keep"]','migration-fixture',$4,$5,4,1,2)`,
        [id, category, title, rich ? source.bytes : null, rich ? source.text :
          name === "note-bad" ? "Some [unqualified](https://example.test) markup." : rawMarkdown]);
        await query(`INSERT INTO document_collaborators(doc_id,user_id,role,created_at)
          VALUES ($1,'editor','editor',0),($1,'viewer','viewer',0)`, [id]);
      }
      await query(`INSERT INTO media(id,doc_id,name,mime,size,data,created_by,created_at)
        VALUES ($1,'sc05d-doc-rich','fixture.png','image/png',1,$2,'owner',0)`, [image, Buffer.from([42])]);
      await query(`INSERT INTO snapshots(id,doc_id,name,title,text,document_state,created_by,created_at)
        VALUES ('binary','sc05d-doc-rich','First version','Saved original version',$1,$2,'owner',0),
               ('markdown','sc05d-doc-rich','Historical version','Historical title',$3,NULL,'owner',0),
               ('unsafe','sc05d-doc-rich','Unqualified old version','Unsafe',$4,NULL,'owner',0)`,
      [withMedia.text, withMedia.bytes, rawMarkdown, "[external image](https://example.test)"]);
      await query(`CREATE FUNCTION interrupt_fixture_migration() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.id = 'sc05d-note-rich' AND OLD.content_format <> NEW.content_format
            THEN RAISE EXCEPTION 'synthetic migration failure'; END IF;
          RETURN NEW;
        END; $$`);
      await query(`CREATE TRIGGER interrupt_fixture_migration BEFORE UPDATE OF content_format ON documents
        FOR EACH ROW EXECUTE FUNCTION interrupt_fixture_migration()`);
    });
  } else if (operation === "interrupt") {
    const { migrateLegacyDocument } = await import("../src/commandAuthority");
    const { withLegacyMigrationFence } = await import("../src/sync");
    const transaction = db.transaction.bind(db);
    db.transaction = work => transaction(query => work(async <T>(sql: string, args?: unknown[]) => {
      const rows = await query<T>(sql, args);
      if (sql.startsWith("INSERT INTO document_command_heads")) {
        console.log("Migration checkpoint staged before commit");
        await Bun.sleep(20_000);
      }
      return rows;
    }));
    const owner = await db.get<{ token_version: number }>("SELECT token_version FROM users WHERE id = 'owner'");
    await migrateLegacyDocument("sc05d-note-crash", { userId: "owner", tokenVersion: owner!.token_version,
      credentialBinding: "isolated-crash", expiresAt: Date.now() + 30_000 }, { requestId: "interrupt" }, withLegacyMigrationFence);
  } else if (operation === "allow-retry") {
    await db.run("DROP TRIGGER interrupt_fixture_migration ON documents");
  } else if (operation === "inspect") {
    const docs = await db.query(`SELECT d.id, d.content_format AS format, encode(d.document_state, 'base64') AS state,
      d.content_text AS text, d.title, d.tags, d.workspace, d.created_at,
      (SELECT COUNT(*) FROM document_collaborators WHERE doc_id = d.id) AS collaborators,
      h.generation, h.revision, h.digest, m.original_digest, m.original_format, m.original_text,
      encode(m.original_state, 'base64') AS original_state
      FROM documents d LEFT JOIN document_command_heads h ON h.doc_id = d.id
      LEFT JOIN document_legacy_migrations m ON m.doc_id = d.id ORDER BY d.id`);
    const snapshots = await db.query(`SELECT id, doc_id, title, content_format AS format, text, encode(document_state, 'base64') AS state
      FROM snapshots ORDER BY id`);
    const [counts] = await db.query(`SELECT (SELECT COUNT(*) FROM document_legacy_migrations) AS migrations,
      (SELECT COUNT(*) FROM users WHERE id = 'owner') AS owners,
      (SELECT COUNT(*) FROM erased_document_ids WHERE id IN ('sc05d-doc-rich','sc05d-note-markdown')) AS retired`);
    console.log(JSON.stringify({ docs, snapshots, counts }));
  } else throw new Error("Unknown migration fixture action");
} finally { await closeDatabase(); }
