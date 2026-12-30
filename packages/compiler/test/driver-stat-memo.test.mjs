// driver/cache/stat-memo.ts: a hash is taken again exactly when a file it was taken of may have changed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, copyFileSync, renameSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { statMemo } from "../src/driver/cache/stat-memo.ts";

function setup(records = new Map()) {
  const stats = new Map([["/a", { size: 1, mtimeMs: 10, ctimeMs: 10, ino: 1, dev: 1 }]]);
  let computed = 0, now = 100_000;
  const host = {
    stat: path => stats.get(path), read: path => records.get(path), write: (path, text) => { records.set(path, text); },
    sha256: text => { let h = 0; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193); return (h >>> 0).toString(16).padStart(64, "0"); },
    now: () => now,
  };
  const memo = statMemo(host, () => "/records");
  return { stats, records, host, at: time => { now = time; }, count: () => computed, ask: (m = memo) => m("", ["/a"], () => String(++computed).padStart(64, "0")) };
}

test("an unchanged file is not hashed again, by this process or the next one", () => {
  const t = setup();
  const first = t.ask();
  assert.equal(t.ask(), first);
  assert.equal(t.ask(statMemo(t.host, () => "/records")), first);
  assert.equal(t.count(), 1);
});

test("any part of the stat that moves hashes again", () => {
  const t = setup();
  t.ask();
  for (const field of ["size", "mtimeMs", "ctimeMs", "ino", "dev"]) {
    t.stats.get("/a")[field]++;
    t.ask();
  }
  assert.equal(t.count(), 6);
});

test("a file changed just now is hashed every time and leaves no record", () => {
  const t = setup();
  t.at(1000);
  t.ask();
  t.ask();
  assert.equal(t.count(), 2);
  assert.equal(t.records.size, 0);
});

test("a damaged record is computed again, and without a directory records end with the process", () => {
  const t = setup();
  t.ask();
  for (const [path, text] of t.records) t.records.set(path, "f" + text.slice(1));
  t.ask(statMemo(t.host, () => "/records"));
  assert.equal(t.count(), 2);
  const none = statMemo(t.host, () => undefined), before = t.records.size;
  t.ask(none);
  t.ask(none);
  assert.equal(t.count(), 3);
  assert.equal(t.records.size, before);
});

test("a file replaced in the clock tick of its writing is not taken for the old one, though its whole stat is the same", () => {
  const t = setup();
  t.stats.get("/a").mtimeMs = t.stats.get("/a").ctimeMs = 99_999;
  let content = "old";
  const read = () => t.host.sha256(content);
  const memo = statMemo(t.host, () => "/records");
  assert.equal(memo("", ["/a"], read), t.host.sha256("old"));
  content = "new";
  assert.equal(memo("", ["/a"], read), t.host.sha256("new"));
});

// Real files. The clock is put ahead, so that they are old enough to be recorded without a wait
test("a tool replaced with the size and the mtime of the old one is hashed again, in place or copied over it", async t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-stat-memo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const records = new Map(), sha256 = data => createHash("sha256").update(data).digest("hex");
  const memo = statMemo({
    stat: path => statSync(path), read: path => records.get(path), write: (path, text) => { records.set(path, text); },
    sha256, now: () => Date.now() + 60_000,
  }, () => "/records");
  const tool = join(dir, "tool"), other = join(dir, "other");
  const put = (path, text) => { writeFileSync(path, text); utimesSync(path, 1700000000, 1700000000); };
  const ask = () => memo("", [tool], () => sha256(readFileSync(tool)));
  const later = () => new Promise(resolve => setTimeout(resolve, 50)); // past the tick of the kernel's file times
  put(tool, "one");
  assert.equal(ask(), sha256("one"));
  await later();
  put(tool, "two"); // the same inode: only ctime moves
  assert.equal(ask(), sha256("two"));
  await later();
  put(other, "six");
  copyFileSync(other, tool);
  utimesSync(tool, 1700000000, 1700000000);
  assert.equal(ask(), sha256("six"));
  await later();
  put(other, "ten");
  renameSync(other, tool); // another inode, as an installer does
  assert.equal(ask(), sha256("ten"));
});
