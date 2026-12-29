// G-DB-002: exercise Lapis, filesystem access and SQLite in the same Lapis archive.
// Like e2e-app-lapis.test.mjs, this fixture runs as the lapis package to test its private native bindings.
import { LapisCompositor, createLapisHost } from "lith:native:lapis";
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from "lith:fs";
import { cwd } from "lith:process";
import { defineSchema, query } from "@typelith/db";
import { openSync } from "@typelith/db/sqlite";

const hex = (n: number): string => (n >>> 0).toString(16).padStart(8, "0");

// ---- lith:native:lapis
console.log("lapis versions", LapisCompositor.version(), LapisCompositor.wireVersion());
const host = createLapisHost();
host.start(16, 16, 0, 0x336699ff, 0);
host.step(16);
console.log("lapis pixel", hex(host.pixel(3, 3)), host.framesDone());
host.stop();

// ---- lith:fs and lith:process (lith's default features)
const base = cwd() + "/.db-lapis-" + String(Date.now()) + "-" + String(Math.floor(Math.random() * 1e9));
const note = base + ".txt";
const file = base + ".sqlite";
writeFileSync(note, "hello from lith:fs");
console.log("fs read", readFileSync(note, "utf8"));
console.log("fs exists", existsSync(note), existsSync(file));

// ---- @typelith/db/sqlite
const schema = defineSchema({
  dialect: "sqlite",
  migrations: [{ version: 1, name: "init", sql: "create table notes (id integer primary key, body text not null);\n" }],
});
interface IdRow { id: number }
interface NoteRow { id: number; body: string }
const addNote = query<{ body: string }, IdRow>("addNote", { sqlite: "insert into notes (body) values (?) returning id" }, ["body"], (r) => ({ id: r.int(0) }));
const allNotes = query<void, NoteRow>("allNotes", { sqlite: "select id, body from notes order by id" }, [], (r) => ({ id: r.int(0), body: r.text(1) }));

const db = openSync(file, { schema });
db.single(addNote({ body: readFileSync(note, "utf8") }));
db.single(addNote({ body: "second" }));
console.log("db rows", db.query(allNotes()).map((r) => String(r.id) + ":" + r.body).join(","));
db.close();
const size = statSync(file)?.size ?? 0;
console.log("db file", existsSync(file), size > 0);

const again = openSync(file, { schema });
console.log("db reopened", again.query(allNotes()).length);
again.close();

rmSync(note);
rmSync(file);
console.log("cleaned", existsSync(note), existsSync(file));
console.log("done");
