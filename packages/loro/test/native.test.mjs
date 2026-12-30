import { rustTriple } from "../../compiler/src/driver/project/prefix.ts"
import assert from "node:assert/strict"
import { execFile, execFileSync, spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { DatabaseSync } from "node:sqlite"
import { LoroDoc } from "loro-crdt"
import { LoroDoc as WebDocument } from "@typelith/loro"
import test, { describe } from "node:test"
import { buildProgramAsync, runProgram } from "../../compiler/test/support/build-program.mjs"

const cwd = resolve(import.meta.dirname, "../../..")
const compare = (args, env = process.env) => promisify(execFile)(process.execPath, ["packages/loro/test/compare.mjs", ...args], {cwd, env})
// Asked before any case starts: the call blocks this process, which has the builds of the cases to read from
const prefix = execFileSync(process.execPath, ["tools/lith-native.mjs", "prefix"], {cwd, encoding: "utf8"}).trim()

// Each case builds a program of its own into a directory of its own
describe("loro", {concurrency: availableParallelism()}, () => {

for (const mode of ["dev", "release"]) {
  test(`native snapshots and frontiers match WASM (${mode})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "loro-core-"))
    const exe = join(dir, "core")
    try {
      await buildProgramAsync(["--" + mode,
        "--lib", join(prefix, "lib/lith", rustTriple(process.platform, process.arch), "liblith.a"),
        "--project", "packages/loro/test/core.json", "-o", exe], {cwd, env: {...process.env, LITH_HOME: prefix}})
      await compare(["core", exe])
    } finally { rmSync(dir, {recursive: true, force: true}) }
  })

  test(`native Loro and SQLite recover after SIGKILL (${mode})`, async () => {
    // The stores sync at every commit, which is no subject here and is slow on a busy disk: their files are in memory. A
    // killed process leaves them there as on a disk.
    const dir = mkdtempSync(join(existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), "ed4-"))
    // Not in memory: a mount for shared memory may refuse programs, and is small in a container.
    const built = mkdtempSync(join(tmpdir(), "ed4-build-"))
    const exe = join(built, "writer")
    try {
      await buildProgramAsync(["--" + mode,
        "--lib", join(prefix, "lib/lith", rustTriple(process.platform, process.arch), "liblith.a"),
        "--project", "packages/loro/test/tsconfig.json", "-o", exe], {cwd, env: {...process.env, LITH_HOME: prefix}})
      const child = spawn(exe, [], {cwd: dir, timeout: 30000})
      let out = "", err = "", killed = false
      child.stderr.on("data", chunk => { err += chunk })
      child.stdout.on("data", chunk => {
        out += chunk
        if (out.includes("append durable\n")) killed = child.kill("SIGKILL")
      })
      const [, signal] = await once(child, "close")
      assert.equal(killed, true, out + err)
      assert.equal(signal, "SIGKILL")
      const db = new DatabaseSync(join(dir, "history.db"))
      try {
        assert.equal(db.prepare("SELECT version FROM doc_blobs").get().version, 1)
        assert.equal(db.prepare("SELECT max(seq) AS n FROM doc_updates").get().n, 2)
        const upstream = new LoroDoc()
        upstream.import(db.prepare("SELECT snapshot FROM doc_blobs").get().snapshot)
        const block = upstream.getMap("doc").get("children").get(0)
        assert.equal(block.get("attributes").get("id"), "test")
        assert.deepEqual(block.get("children").get(0).toDelta(), [{insert: "👩‍💻", attributes: {strong: {}}}])
        upstream.import(db.prepare('SELECT "update" FROM doc_updates WHERE seq=2').get().update)
        assert.equal(upstream.getText("body").toString(), "第一版追加内容%_")
        // Seed a second document through the web kernel. Native must decode
        // both its compacted snapshot and a separately encoded incremental tail.
        const web = new WebDocument(81)
        web.getText("body").insert(0, "网页👨‍👩‍👧‍👦")
        const base = web.version()
        db.prepare("INSERT INTO docs(id,kind,title,created,updated) VALUES('web','memo','web',1,1)").run()
        db.prepare("INSERT INTO doc_blobs VALUES('web',?,1)").run(web.export({mode:"snapshot"}))
        const append = db.prepare('INSERT INTO doc_updates(doc_id,seq,"update",at,frontiers) VALUES(?, ?, ?,1,?)')
        append.run('web',1, web.export({mode:"update",from:new WebDocument().version()}), web.frontiers())
        web.getText("body").insert(2, "更新")
        append.run('web',2, web.export({mode:"update",from:base}), web.frontiers())
        db.exec("CREATE TRIGGER inject BEFORE INSERT ON tags WHEN NEW.path='bad' BEGIN SELECT RAISE(ABORT,'test failure'); END")
      } finally { db.close() }
      const portable = new DatabaseSync(join(dir, "fallback.db"))
      try { portable.exec("CREATE TABLE fts(doc_id TEXT PRIMARY KEY,title TEXT NOT NULL,body TEXT NOT NULL)") }
      finally { portable.close() }
      const result = runProgram(exe, [], {cwd: dir, timeout: 30000})
      assert.match(result, /loro ok\n/)
      assert.match(result, /store ok\n/)
      if (process.platform === "linux") assert.match(result, /fts5 trigram\n/)
    } finally { for (const d of [dir, built]) rmSync(d, {recursive: true, force: true}) }
  })
}

// The web run of sync.ts cannot see what only a compiled program refuses (a write past the end of an array).
test("native mounted editor sync matches the web editor", async () => {
  const dir = mkdtempSync(join(tmpdir(), "loro-sync-"))
  const exe = join(dir, "sync")
  try {
    await buildProgramAsync(["--dev", "--project", "packages/loro/test/sync.json", "-o", exe], {cwd, env: {...process.env, LITH_HOME: prefix}})
    await compare(["sync", exe], {...process.env, LITH_UI_WINDOW: "0"})
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

}) // describe
