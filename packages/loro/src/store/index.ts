import { ownBytes, type Bytes } from "@typelith/bindgen-runtime/bytes"
import { type SyncDatabase, type SyncQueryable, type UnsafeRow } from "@typelith/db"
import { openSync } from "@typelith/db/sqlite"
import { LoroDoc, type Frontiers, type VersionVector } from "../index.js"
import { initDocs, initSearch, schema } from "./schema.js"

export { Autosave } from "./autosave.js"

export interface Projection {
  title: string
  body: string
  tags: string[]
}
export interface Entry {
  id: string
  kind: "doc" | "memo"
  title: string
  created: number
  updated: number
  pinned: boolean
  deletedAt: number | null
}
export interface Version { seq: number; at: number; frontiers: Bytes; continuedFrom: number | null }

function entry(row: UnsafeRow): Entry {
  return {
    id: String(row["id"]), kind: row["kind"] === "memo" ? "memo" : "doc",
    title: String(row["title"]), created: Number(row["created"]), updated: Number(row["updated"]),
    pinned: row["pinned"] === 1, deletedAt: row["deleted_at"] as number | null
  }
}

function latest(db: SyncQueryable, id: string, creation: string | null = null): number {
  return Number(db.unsafe.query(
    "SELECT COALESCE(MAX(seq),0) AS n FROM doc_updates JOIN docs ON id=doc_id WHERE id=? AND (? IS NULL OR creation=?)",
    [id, creation, creation])[0]!["n"])
}

function project(db: SyncQueryable, id: string, data: Projection, at: number): void {
  const sql = db.unsafe
  sql.execute("UPDATE docs SET title=?,updated=?,projection_dirty=0 WHERE id=?", [data.title, at, id])
  sql.execute("DELETE FROM tags WHERE doc_id=?", [id])
  for (const tag of new Set(data.tags)) sql.execute("INSERT INTO tags VALUES(?,?)", [id, tag])
  unindex(db, id)
  sql.execute("INSERT INTO fts(doc_id,title,body) VALUES(?,?,?)", [id, data.title, data.body])
  sql.execute("UPDATE docs SET fts_row=last_insert_rowid() WHERE id=?", [id])
}

/**
 * doc_id is not indexed, so finding a row by it reads the whole index. fts_row remembers where it is; an older writer rewrites
 * the row without saying so, and then the search over everything finds it.
 */
function unindex(db: SyncQueryable, id: string): void {
  const sql = db.unsafe
  const row = sql.query("SELECT fts.rowid AS n FROM docs JOIN fts ON fts.rowid=docs.fts_row AND fts.doc_id=docs.id WHERE docs.id=?", [id])[0]
  if (row) sql.execute("DELETE FROM fts WHERE rowid=?", [row["n"]!])
  else sql.execute("DELETE FROM fts WHERE doc_id=?", [id])
}

function snapshot(db: SyncQueryable, id: string, doc: LoroDoc, seq: number): void {
  const bytes = doc.export({mode: "snapshot"})
  db.unsafe.execute("INSERT OR REPLACE INTO doc_blobs VALUES(?,?,?)", [id, bytes, seq])
}

/**
 * Snapshots only shorten the next open. One that cannot be written, on a disk nearly full say, says nothing about the revision
 * already on the disk: the save has succeeded, and a later one tries again. Not each of them: a snapshot is the whole document,
 * and a long one would make every save wait for nothing.
 */
const RETRY = 16
class Snapshots {
  /** The revision each document was last tried at. */
  private readonly tried = new Map<string, number>()
  private readonly db: SyncDatabase
  private readonly interval: number
  constructor(db: SyncDatabase, interval: number) {
    this.db = db
    this.interval = interval
  }

  /** Not every revision comes here, so what counts is that a multiple of the interval has been passed. */
  after(id: string, seq: number, make: () => void): void {
    try {
      const last = Number(this.db.unsafe.query("SELECT version FROM doc_blobs WHERE doc_id=?", [id])[0]?.["version"] ?? 0)
      const tried = this.tried.get(id) ?? 0
      if (Math.floor(seq / this.interval) === Math.floor(last / this.interval)) return
      if (tried > last && seq - tried < Math.min(RETRY, this.interval)) return
      this.tried.set(id, seq)
      make()
    } catch (error) {
      console.error("Document " + id + " has no new snapshot: " + (error instanceof Error ? error.message : String(error)))
    }
  }
}

/** One revision, ready to write: everything the transaction needs, so another thread can run it. */
export interface Commit {
  creation: string
  id: string
  seq: number
  update: Bytes
  at: number
  frontiers: Bytes
  previous: number | null
  /** What the lists and the search show of it. Null leaves them as they are, until the next revision. */
  data: Projection | null
}
/** Runs a commit elsewhere; resolves once it is on the disk. */
export type Write = (commit: Commit) => Promise<void>

function append(tx: SyncQueryable, c: Commit): void {
  if (latest(tx, c.id, c.creation) !== c.seq - 1) throw new Error("Stale draft")
  tx.unsafe.execute('INSERT INTO doc_updates(doc_id,seq,"update",at,frontiers,continuedFrom) VALUES(?,?,?,?,?,?)',
    [c.id, c.seq, c.update, c.at, c.frontiers, c.previous])
  if (c.data) project(tx, c.id, c.data, c.at)
  else tx.unsafe.execute("UPDATE docs SET projection_dirty=1 WHERE id=?", [c.id])
}

// A draft holds the clock of its last durable commit. Advance it only after
// SQLite COMMIT succeeds, so a failed save can be retried without losing edits.
export class Draft {
  readonly creation: string
  readonly id: string
  readonly doc: LoroDoc
  private readonly db: SyncDatabase
  private readonly snapshots: Snapshots
  private seq: number
  private clock: VersionVector

  constructor(db: SyncDatabase, id: string, doc: LoroDoc, seq: number, snapshots: Snapshots, creation: string) {
    this.creation = creation
    this.db = db
    this.id = id
    this.doc = doc
    this.seq = seq
    this.snapshots = snapshots
    this.clock = doc.version()
  }

  private lastAuto: number | null = null

  get revision(): number { return this.seq }

  private pendingEdit: number | null = null
  // The commit another thread is writing, until it answers or save() overtakes it.
  private flying: { commit: Commit; clock: VersionVector } | null = null

  // Compare adjacent edits, even when a continuous burst takes two seconds
  // to reach disk. A gap inside a burst also breaks the previous edge.
  noteEdit(at: number): void {
    const last = this.pendingEdit ?? this.lastAuto
    if (last !== null && (at < last || at - last >= 1000)) this.lastAuto = null
    this.pendingEdit = at
  }

  endGroup(): void {
    this.lastAuto = null
    this.pendingEdit = null
  }

  /** Everything in it is on the disk. */
  get settled(): boolean {
    const clock = this.doc.version()
    return !this.flying && this.pendingEdit === null && clock.length === this.clock.length && clock.every((v, i) => this.clock[i] === v)
  }

  assertCurrent(): void {
    if (latest(this.db, this.id, this.creation) !== this.seq) throw new Error("Stale draft")
  }

  private prepare(data: Projection | null, automatic: boolean): { commit: Commit; clock: VersionVector } {
    if (this.doc.readOnly) throw new Error("Cannot save a checkout")
    const at = Date.now()
    const update = this.doc.export({mode: "update", from: this.clock})
    if (automatic && this.pendingEdit === null) this.noteEdit(at)
    const previous = automatic && this.lastAuto !== null ? this.seq : null
    return {
      commit: {id: this.id, creation: this.creation, seq: this.seq + 1, update, at, frontiers: this.doc.frontiers(), previous, data},
      clock: this.doc.version(),
    }
  }
  private landed(next: { commit: Commit; clock: VersionVector }): void {
    this.seq = next.commit.seq
    this.clock = next.clock
  }

  /** On the disk when it returns. Takes over from a saveIn() that has not answered. */
  save(data: Projection, automatic = false): number {
    this.write(data, automatic)
    this.snapshots.after(this.id, this.seq, () => this.compact())
    return this.seq
  }

  /**
   * A revision to go back to, on the disk when it returns. Costs what changed since the last one, not the document, so it can be
   * made in the middle of an edit. save() has to follow: until then the lists and the search know nothing of it.
   */
  checkpoint(): number {
    this.write(null, false)
    return this.seq
  }

  private write(data: Projection | null, automatic: boolean): void {
    // The write lock waits for a commit in progress; one that has not begun finds its revision taken.
    const next = this.db.transaction(tx => {
      if (this.flying && this.written(tx, this.flying.commit)) this.landed(this.flying)
      const next = this.prepare(data, automatic)
      append(tx, next.commit)
      return next
    }, {mode: "immediate"})
    this.flying = null
    this.lastAuto = automatic ? this.pendingEdit : null
    this.pendingEdit = null
    this.landed(next)
  }

  private written(db: SyncQueryable, commit: Commit): boolean {
    const row = db.unsafe.query('SELECT "update" FROM doc_updates WHERE doc_id=? AND seq=?', [this.id, commit.seq])[0]
    const found = row?.["update"] as Uint8Array | undefined, sent = commit.update
    return !!found && found.length === sent.length && found.every((b, i) => b === sent[i])
  }

  /** An automatic save on another thread. True once on the disk; false if save() overtook it. One at a time. */
  async saveIn(write: Write, data: Projection): Promise<boolean> {
    if (this.flying) throw new Error("A save is in progress")
    const next = this.prepare(data, true), before = this.lastAuto, edit = this.pendingEdit
    this.flying = next
    this.lastAuto = edit
    this.pendingEdit = null
    try {
      await write(next.commit)
    } catch (error) {
      if (this.flying !== next) return false
      this.flying = null
      // A thread may stop after its commit: the revision is there, and only the answer is missing.
      if (this.written(this.db, next.commit)) {
        this.landed(next)
        return true
      }
      this.lastAuto = before
      this.pendingEdit ??= edit
      throw error
    }
    if (this.flying !== next) return false
    this.flying = null
    this.landed(next)
    return true
  }

  compact(): void {
    const clock = this.doc.version()
    if (this.doc.readOnly || clock.length !== this.clock.length || !clock.every((v, i) => this.clock[i] === v))
      throw new Error("Save before compacting")
    this.db.transaction(tx => {
      if (latest(tx, this.id, this.creation) !== this.seq) throw new Error("Stale draft")
      snapshot(tx, this.id, this.doc, this.seq)
    }, {mode: "immediate"})
  }
}

/** A commit is on the disk when it returns. Readers do not wait for it; a second writer waits its turn. */
function configure(db: SyncDatabase): void {
  db.unsafe.execute("PRAGMA synchronous=FULL")
}

const tables = ["tags", "doc_blobs", "doc_updates"]
function erase(tx: SyncQueryable, id: string): void {
  unindex(tx, id)
  for (const table of tables) tx.unsafe.execute("DELETE FROM " + table + " WHERE doc_id=?", [id])
  tx.unsafe.execute("DELETE FROM docs WHERE id=?", [id])
}

export class LoroStore {
  private readonly db: SyncDatabase
  private readonly snapshots: Snapshots
  readonly trigram: boolean

  constructor(path: string, compactEvery = 64, migrate = true) {
    if (!Number.isSafeInteger(compactEvery) || compactEvery < 1) throw new RangeError("Invalid snapshot interval")
    this.db = openSync(path, {schema, migrate, wal: true, busyTimeoutMs: 5000})
    this.snapshots = new Snapshots(this.db, compactEvery)
    try {
      configure(this.db)
      if (migrate) initDocs(this.db)
      this.trigram = initSearch(this.db)
    }
    catch (e) { this.db.close(); throw e }
  }

  close(): void { this.db.close() }

  /** Finish checkpoints interrupted before save(), without appending a revision or changing its timestamp. */
  recoverProjections(projection: (doc: LoroDoc) => Projection): void {
    for (const row of this.db.unsafe.query("SELECT id FROM docs WHERE projection_dirty=1")) {
      const id = String(row["id"])
      try {
        const draft = this.open(id), data = projection(draft.doc)
        this.db.transaction(tx => {
          if (latest(tx, id, draft.creation) !== draft.revision) throw new Error("Stale draft")
          const head = tx.unsafe.query("SELECT at FROM doc_updates WHERE doc_id=? AND seq=?", [id, draft.revision])[0]!
          project(tx, id, data, Number(head["at"]))
        }, {mode: "immediate"})
      } catch (error) {
        // An unreadable document must not block the others. Its marker stays for the next open.
        console.error("Cannot rebuild projection for " + id, error instanceof Error ? error.name : "error")
      }
    }
  }

  /** Writes a revision a Draft prepared, usually on another thread's store. */
  commit(c: Commit): void {
    this.db.transaction(tx => append(tx, c), {mode: "immediate"})
    this.snapshots.after(c.id, c.seq, () => this.compact(c.id))
  }
  private compact(id: string): void {
    const draft = this.open(id)
    // A newer revision may have landed meanwhile; a later save compacts it.
    this.db.transaction(tx => {
      if (latest(tx, id, draft.creation) === draft.revision) snapshot(tx, id, draft.doc, draft.revision)
    }, {mode: "immediate"})
  }

  create(id: string, kind: "doc" | "memo", doc: LoroDoc, data: Projection): Draft {
    if (doc.readOnly) throw new Error("Cannot create from a checkout")
    const at = Date.now()
    const bytes = doc.export({mode: "update", from: new LoroDoc().version()})
    const creation = this.db.transaction(tx => {
      const row = tx.unsafe.query("INSERT INTO docs(id,kind,title,created,updated,creation) VALUES(?,?,?,?,?,hex(randomblob(16))) RETURNING creation",
        [id, kind, data.title, at, at])[0]!
      tx.unsafe.execute('INSERT INTO doc_updates(doc_id,seq,"update",at,frontiers) VALUES(?,?,?,?,?)',
        [id, 1, bytes, at, doc.frontiers()])
      snapshot(tx, id, doc, 1)
      project(tx, id, data, at)
      return String(row["creation"])
    }, {mode: "immediate"})
    return new Draft(this.db, id, doc, 1, this.snapshots, creation)
  }

  open(id: string): Draft {
    return this.db.transaction(tx => {
      const row = tx.unsafe.query("SELECT snapshot,version,creation FROM doc_blobs JOIN docs ON id=doc_id WHERE doc_id=?", [id])[0]
      if (!row) throw new Error("Unknown document " + id)
      const doc = new LoroDoc()
      doc.import(row["snapshot"] as Uint8Array)
      let seq = Number(row["version"])
      for (const delta of tx.unsafe.query('SELECT seq,"update" FROM doc_updates WHERE doc_id=? AND seq>? ORDER BY seq', [id, seq])) {
        if (++seq !== delta["seq"]) throw new Error("Missing update")
        doc.import(delta["update"] as Uint8Array)
      }
      return new Draft(this.db, id, doc, seq, this.snapshots, String(row["creation"]))
    })
  }

  versions(id: string): Version[] {
    return this.db.unsafe.query("SELECT seq,at,frontiers,continuedFrom FROM doc_updates WHERE doc_id=? ORDER BY seq", [id])
      .map(r => ({seq: Number(r["seq"]), at: Number(r["at"]), frontiers: ownBytes(r["frontiers"] as Uint8Array),
        continuedFrom: r["continuedFrom"] as number | null}))
  }

  history(id: string): Version[] {
    const rows = this.versions(id)
    return rows.filter((row, i) => rows[i + 1]?.continuedFrom !== row.seq)
  }

  private frontier(id: string, seq: number): Frontiers {
    const row = this.db.unsafe.query("SELECT frontiers FROM doc_updates WHERE doc_id=? AND seq=?", [id, seq])[0]
    if (!row) throw new Error("Unknown version")
    return row["frontiers"] as Uint8Array
  }

  checkout(id: string, seq: number): LoroDoc {
    const at = this.frontier(id, seq)
    const doc = this.open(id).doc
    doc.checkout(at)
    return doc
  }

  restore(id: string, seq: number, projection: (doc: LoroDoc) => Projection, expected?: number): Draft {
    const draft = this.open(id)
    if (expected !== undefined && draft.revision !== expected) throw new Error("Stale draft")
    draft.doc.revertTo(this.frontier(id, seq))
    draft.save(projection(draft.doc))
    return draft
  }

  /** The callback borrows a read-only view until the next step. */
  replay(id: string, visit: (seq: number, doc: LoroDoc) => void): void {
    const doc = new LoroDoc()
    const end = latest(this.db, id)
    for (let seq = 1; seq <= end; seq++) {
      const row = this.db.unsafe.query('SELECT "update",frontiers FROM doc_updates WHERE doc_id=? AND seq=?', [id, seq])[0]
      if (!row) throw new Error("Missing update")
      doc.import(row["update"] as Uint8Array)
      doc.checkout(row["frontiers"] as Uint8Array)
      visit(seq, doc)
      if (seq < end) doc.attach()
    }
  }

  list(trash = false): Entry[] {
    return this.db.unsafe.query("SELECT * FROM docs WHERE (deleted_at IS NOT NULL)=? ORDER BY pinned DESC,updated DESC,id", [trash ? 1 : 0]).map(entry)
  }
  pin(id: string, value: boolean): void {
    this.db.unsafe.execute("UPDATE docs SET pinned=? WHERE id=?", [value ? 1 : 0, id])
  }
  trash(id: string, value: boolean): void {
    this.db.unsafe.execute("UPDATE docs SET deleted_at=? WHERE id=?", [value ? Date.now() : null, id])
  }
  /** The draft is what the library holds: all of it is on the disk, nobody wrote a later revision, and it is not deleted. */
  current(draft: Draft): boolean {
    if (!draft.settled || latest(this.db, draft.id, draft.creation) !== draft.revision) return false
    const row = this.db.unsafe.query("SELECT deleted_at FROM docs WHERE id=?", [draft.id])[0]
    return !!row && row["deleted_at"] === null
  }
  /** When its content last changed on the disk. Opening it changes nothing. */
  updated(id: string): number {
    return Number(this.db.unsafe.query("SELECT updated FROM docs WHERE id=?", [id])[0]?.["updated"] ?? 0)
  }
  /**
   * Deletes, for good, a document that nobody edited since it was created. False, and nothing changes, when the draft holds edits
   * that are not on the disk or still on their way there, or the library has any revision after the first, whoever wrote it.
   */
  discard(draft: Draft): boolean {
    const { id } = draft
    if (draft.revision !== 1 || !draft.settled) return false
    return this.db.transaction(tx => {
      if (latest(tx, id, draft.creation) !== 1) return false
      erase(tx, id)
      return true
    }, {mode: "immediate"})
  }
  /**
   * Deletes documents of the trash for good, with every revision. `names` reads from a stored update the files outside the library
   * it speaks of. The result is those that no document left ever spoke of: all updates are searched, so an older revision, the
   * undo of an open document and a document that cannot be read keep their files.
   */
  purge(ids: readonly string[], names: (update: Uint8Array) => string[]): string[] {
    return this.db.transaction(tx => {
      const found = new Set<string>()
      for (const id of ids) {
        if (!tx.unsafe.query("SELECT 1 FROM docs WHERE id=? AND deleted_at IS NOT NULL", [id]).length) throw new Error("Not in the trash")
        for (const row of tx.unsafe.query('SELECT "update" FROM doc_updates WHERE doc_id=?', [id]))
          for (const name of names(row["update"] as Uint8Array)) found.add(name)
        erase(tx, id)
      }
      return [...found].filter(name => !tx.unsafe.query('SELECT 1 FROM doc_updates WHERE instr("update",CAST(? AS BLOB))>0 LIMIT 1', [name]).length)
    }, {mode: "immediate"})
  }
  tags(id: string): string[] {
    return this.db.unsafe.query("SELECT path FROM tags WHERE doc_id=? ORDER BY path", [id]).map(r => String(r["path"]))
  }
  search(query: string): Entry[] {
    const from = " FROM fts JOIN docs ON docs.id=fts.doc_id WHERE deleted_at IS NULL"
    const order = " ORDER BY pinned DESC,updated DESC,docs.id"
    if (this.trigram && Array.from(query).length >= 3) {
      const phrase = '"' + query.replaceAll('"', '""') + '"'
      return this.db.unsafe.query("SELECT docs.*" + from + " AND fts MATCH ?" + order, [phrase]).map(entry)
    }
    // LIKE folds the case of ASCII only, unlike the trigram index. Only other letters that have a case need every text in here.
    if (Array.from(query).some(c => c > "\x7f" && c.toLowerCase() !== c.toUpperCase())) {
      const wanted = query.toLowerCase()
      return this.db.unsafe.query("SELECT docs.*,fts.title AS heading,fts.body AS body" + from + order)
        .filter(row => String(row["heading"]).toLowerCase().includes(wanted) || String(row["body"]).toLowerCase().includes(wanted))
        .map(entry)
    }
    const pattern = "%" + query.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_") + "%"
    return this.db.unsafe.query("SELECT docs.*" + from + " AND (fts.title LIKE ? ESCAPE '!' OR fts.body LIKE ? ESCAPE '!')" + order, [pattern, pattern])
      .map(entry)
  }
}
