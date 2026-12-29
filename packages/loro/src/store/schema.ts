import { defineSchema, type SyncDatabase } from "@typelith/db"

export const schema = defineSchema({ dialect: "sqlite", migrations: [{
  version: 1, name: "loro",
  sql: `
CREATE TABLE docs(
 id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('doc','memo')),
 title TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
 pinned INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER
);
CREATE TABLE doc_blobs(
 doc_id TEXT PRIMARY KEY NOT NULL REFERENCES docs(id),
 snapshot BLOB NOT NULL, version INTEGER NOT NULL
);
CREATE TABLE doc_updates(
 doc_id TEXT NOT NULL REFERENCES docs(id), seq INTEGER NOT NULL,
 "update" BLOB NOT NULL, at INTEGER NOT NULL, frontiers BLOB NOT NULL,
 PRIMARY KEY(doc_id,seq)
);
CREATE TABLE tags(
 doc_id TEXT NOT NULL REFERENCES docs(id), path TEXT NOT NULL,
 PRIMARY KEY(doc_id,path)
);
CREATE INDEX tag_paths ON tags(path,doc_id);
`
}, {
  version: 2, name: "automatic save groups",
  sql: "ALTER TABLE doc_updates ADD COLUMN continuedFrom INTEGER CHECK(continuedFrom IS NULL OR (seq>2 AND continuedFrom=seq-1));"
}] })

// Earlier writers tolerate extra columns, but refuse an unknown migration. They omit creation on insert.
export function initDocs(db: SyncDatabase): void {
  // The trigger is installed last, in the same transaction. A normal reopen needs no write lock.
  if (db.unsafe.query("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='docs_creation'").length
    && db.unsafe.query("PRAGMA table_info(docs)").some(row => row["name"] === "fts_row")) return
  db.transaction(tx => {
    const sql = tx.unsafe
    const columns = sql.query("PRAGMA table_info(docs)").map(row => row["name"])
    if (!columns.includes("creation")) sql.execute("ALTER TABLE docs ADD COLUMN creation TEXT NOT NULL DEFAULT ''")
    if (!columns.includes("fts_row")) sql.execute("ALTER TABLE docs ADD COLUMN fts_row INTEGER")
    if (!columns.includes("projection_dirty")) sql.execute("ALTER TABLE docs ADD COLUMN projection_dirty INTEGER NOT NULL DEFAULT 0")
    sql.execute("UPDATE docs SET creation=hex(randomblob(16)) WHERE creation=''")
    sql.execute("CREATE TRIGGER IF NOT EXISTS docs_creation AFTER INSERT ON docs WHEN NEW.creation='' " +
      "BEGIN UPDATE docs SET creation=hex(randomblob(16)) WHERE id=NEW.id; END")
  }, {mode: "immediate"})
}

export function initSearch(db: SyncDatabase): boolean {
  const sql = db.unsafe
  const existing = sql.query("SELECT sql FROM sqlite_master WHERE name='fts'")[0]
  if (existing) {
    if (String(existing["sql"]).includes("USING fts5")) return true
  } else {
    try {
      sql.execute("CREATE VIRTUAL TABLE fts USING fts5(doc_id UNINDEXED,title,body,tokenize='trigram')")
      return true
    } catch (e) {
      const message = String(e)
      if (!message.includes("no such module") && !message.includes("tokenizer")) throw e
      sql.execute("CREATE TABLE fts(doc_id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL)")
    }
  }
  console.warn("Loro store uses SQLite LIKE because FTS5 trigram was unavailable at creation")
  return false
}
