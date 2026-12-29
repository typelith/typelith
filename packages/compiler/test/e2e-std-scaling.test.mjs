// Stdlib behaviour on large inputs (1 dev binary). Output only: no time or size bound, so nothing here catches a path that turned
// quadratic (the gate asserts no wall clock).
//   1. URLSearchParams.prototype.sort on 400 unordered keys with duplicates + surrogate pairs
//      (stable UTF-16 code-unit order).
//   2. Non-ASCII RegExp exec / test / matchAll / replace across multi-KB mixed ASCII + CJK + astral emoji
//      (UTF-8 byte <-> UTF-16 code-unit offset conversion).
//   3. ReadableStream + TransformStream 1,200-chunk FIFO queue order & backpressure
//      (the queue keeps order).
//   4. URL.parse (one parse, the result owns its record) and the opaque-path trailing-space setters.
//   5. 40,000 rejected promises handled later, in reverse and in order (unhandled-rejection list compaction);
//      a second program checks that an unhandled rejection survives the compaction and is still reported.
//   6. JSON.stringify with a 500-item array replacer (Set dedupe keeps the first occurrence, in order).
//   7. Set.prototype.difference walks one snapshot of this set while has() mutates it.
// Every expected line is the stdout of Node 26.12.1 for the same program.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
// @requires-archives
import { runLith } from "./support/lith.mjs";

const lithRoot = resolve(import.meta.dirname, "../../..");

const PROGRAM = `
// 1. URLSearchParams.sort: 400 entries with duplicate keys & astral vs BMP UTF-16 code-unit ordering
// Note: U+FF00 (BMP, code unit 0xFF00) sorts AFTER U+1F600 (surrogate pair 0xD83D 0xDE00) in UTF-16 code units!
const pairs: string[] = [];
pairs.push(["\\uFF00", "bmp-high"].join("="));
pairs.push(["\\u{1F600}", "astral-first"].join("="));
pairs.push(["\\u{1F600}", "astral-second"].join("="));
for (let i = 199; i >= 0; i--) {
  const k = "k" + String(i % 40).padStart(2, "0");
  pairs.push(k + "=v" + String(199 - i));
}
const usp = new URLSearchParams(pairs.join("&"));
usp.sort();
const sortedEntries: string[] = [];
usp.forEach((v, k) => {
  sortedEntries.push(k + ":" + v);
});
// Verify length & stable duplicate ordering for k00 and astral key
const k00 = sortedEntries.filter((e) => e.startsWith("k00:"));
const tail = sortedEntries.slice(-3);
console.log("usp_count=" + String(sortedEntries.length));
console.log("usp_k00=" + k00.join(","));
console.log("usp_tail=" + tail.join("|"));

// 2. Non-ASCII RegExp across multi-KB mixed ASCII + 2/3/4-byte UTF-8
// Segment unit: UTF-16 lengths 1 (a) + 1 (e with acute) + 1 (ideograph) + 2 (emoji) + 1 (b) = 6 code units
const unit = "a\\u00E9\\u4E2D\\u{1F600}b";
const block = unit.repeat(300) + "<TAG_42>\\u4E16\\u754C</TAG_42>" + unit.repeat(50);
const tagRe = /<TAG_(\\d+)>([^<]+)<\\/TAG_\\1>/g;
const m = tagRe.exec(block);
if (!m) throw new Error("tagRe did not match");
console.log("re_index=" + String(m.index) + " re_cap=" + m[1] + ":" + m[2] + " re_last=" + String(tagRe.lastIndex));

const emojiRe = /\\u4E2D\\u{1F600}b/gu;
let emojiHits = 0;
let firstHit = -1;
let secondHit = -1;
for (const hit of block.matchAll(emojiRe)) {
  if (emojiHits === 0) firstHit = hit.index;
  else if (emojiHits === 1) secondHit = hit.index;
  emojiHits++;
}
console.log("emoji_hits=" + String(emojiHits) + " first=" + String(firstHit) + " second=" + String(secondHit));

// 3. ReadableStream -> TransformStream 1,200-chunk FIFO roundtrip
async function runStreams(): Promise<void> {
  const total = 1200;
  let produced = 0;
  const rs = new ReadableStream<number>({
    pull(controller) {
      if (produced < total) {
        controller.enqueue(produced++);
      } else {
        controller.close();
      }
    },
  });
  const ts = new TransformStream<number, number>({
    transform(chunk, controller) {
      controller.enqueue(chunk * 2 + 1);
    },
  });
  const reader = rs.pipeThrough(ts).getReader();
  let count = 0;
  let sum = 0;
  let ordered = true;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    if (step.value !== count * 2 + 1) ordered = false;
    sum += step.value;
    count++;
  }
  console.log("stream_count=" + String(count) + " ordered=" + String(ordered) + " sum=" + String(sum));
}
await runStreams();

// 4. URL.parse: one parse; success, failure, relative-with-base; the result owns its record
const parsed = URL.parse("https://example.com/a/../b?x=1#y");
const bad = URL.parse("http://[::1");
const rel = URL.parse("../c?z", "https://example.com/a/b/");
if (parsed === null || rel === null) throw new Error("URL.parse failed");
parsed.searchParams.append("w", "2");
const again = URL.parse("https://example.com/a/../b?x=1#y");
console.log("url_parse=" + parsed.href + " bad=" + String(bad) + " rel=" + rel.href + " again=" + (again === null ? "null" : again.href) + " inst=" + String(parsed instanceof URL));
// Opaque paths: trailing spaces before "?" / "#" end in %20; the setters strip the rest once query and fragment are gone
const sp = "     ";
const oa = new URL("sc:x" + sp);
const ob = new URL("sc:x" + sp + "#f");
const oc = new URL("sc:x" + sp + "?a=1");
const strip: string[] = [oa.href];
ob.hash = "";
strip.push(ob.href);
oc.searchParams.delete("a");
strip.push(oc.href);
oa.hash = "f";
strip.push(oa.href);
oa.hash = "";
strip.push(oa.href);
console.log("url_strip=" + strip.join("|"));

// 5. 20,000 rejected promises handled in reverse order, then 20,000 handled in order (rejection list compaction)
async function runRejections(): Promise<void> {
  const n = 20000;
  const ps: Promise<number>[] = [];
  for (let i = 0; i < n; i++) ps.push(Promise.reject(i));
  const order: number[] = [];
  const caught: Promise<number>[] = [];
  for (let i = n - 1; i >= 0; i--) caught.push(ps[i]!.catch((e: unknown) => { order.push(e as number); return e as number; }));
  for (let i = 0; i < n; i++) caught.push(Promise.reject(i).then(() => -1, (e: unknown) => e as number));
  const all = await Promise.all(caught);
  let sum = 0;
  for (let i = 0; i < all.length; i++) sum += all[i]!;
  console.log("rej_count=" + String(all.length) + " sum=" + String(sum) + " first=" + order.slice(0, 3).join(",") + " last=" + String(order[order.length - 1]));
}
await runRejections();

// 6. JSON.stringify with a 500-item array replacer (duplicates, numbers, non-key items skipped)
const plist: (string | number)[] = [];
for (let i = 0; i < 500; i++) {
  if (i % 5 === 0) plist.push(i % 40);
  else if (i % 5 === 1) plist.push("k" + String(i % 70));
  else plist.push("k" + String(i % 13));
}
const jsonSrc: Record<string, number> = {};
for (let i = 0; i < 80; i++) jsonSrc["k" + String(i)] = i;
for (let i = 0; i < 40; i += 7) jsonSrc[String(i)] = 1000 + i;
const js = JSON.stringify(jsonSrc, plist);
console.log("json_len=" + String(js.length) + " head=" + js.slice(0, 48) + " tail=" + js.slice(-24));

// 7. Set.prototype.difference walks one snapshot of this set; has() deleting from it changes nothing visited
const sa = new Set<number>([1, 2, 3, 4]);
class SetProbe {
  size = 10;
  has(x: number): boolean {
    if (x === 1) sa.delete(3);
    return x === 2;
  }
  keys(): IterableIterator<number> { return [2].values(); }
}
const d = sa.difference(new SetProbe());
console.log("set_diff=" + [...d].join(",") + " this=" + [...sa].join(","));
`;

const UNHANDLED = `
// An unhandled rejection that is older than 1,000 handled ones is still reported after the list is compacted.
const lost = Promise.reject(new Error("kept-after-compaction"));
const ps: Promise<number>[] = [];
for (let i = 0; i < 1000; i++) ps.push(Promise.reject(i));
for (let i = 0; i < 1000; i++) ps[i]!.catch(() => 0);
console.log("handled=" + String(ps.length) + " lost=" + String(lost instanceof Promise));
`;

async function buildDev(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "lith-std-scale-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = join(dir, "main.ts");
  const exe = join(dir, "main");
  writeFileSync(entry, source);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify({
      extends: join(lithRoot, "tsconfig.subset.json"),
      compilerOptions: { noEmit: true, moduleDetection: "force" },
      files: [join(lithRoot, "packages/std/types.d.ts")],
      include: ["*.ts"],
    }),
  );
  const { code, stderr } = await runLith(["build", entry, "-o", exe, "--jobs", "2"]);
  assert.equal(code, 0, stderr);
  return exe;
}

test("stdlib scaling & UTF-16/stream invariants (URLSearchParams.sort, non-ASCII RegExp, Streams FIFO, URL.parse, rejections, JSON replacer, Set.difference)", async (t) => {
  const exe = await buildDev(t, PROGRAM);
  const res = spawnSync(exe, [], { encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split("\n");
  assert.deepEqual(lines, [
    "usp_count=203",
    // i=199->v0 (199%40=39), i=160->v39 (160%40=0), i=120->v79, i=80->v119, i=40->v159, i=0->v199
    "usp_k00=k00:v39,k00:v79,k00:v119,k00:v159,k00:v199",
    // Surrogate high 0xD83D < BMP 0xFF00, and duplicate astral keys stay in insertion order!
    "usp_tail=\u{1F600}:astral-first|\u{1F600}:astral-second|\uFF00:bmp-high",
    // 300 * 6 = 1800 UTF-16 code units; the tag with two ideographs is 19 UTF-16 code units -> lastIndex = 1819
    "re_index=1800 re_cap=42:世界 re_last=1819",
    // Inside a unit the ideograph starts at UTF-16 offset 2, next at 2 + 6 = 8; 300 + 50 = 350 hits
    "emoji_hits=350 first=2 second=8",
    // sum_{k=0}^{1199} (2k + 1) = 1200^2 = 1440000
    "stream_count=1200 ordered=true sum=1440000",
    "url_parse=https://example.com/b?x=1&w=2#y bad=null rel=https://example.com/a/c?z again=https://example.com/b?x=1#y inst=true",
    "url_strip=sc:x|sc:x    %20|sc:x    %20|sc:x#f|sc:x",
    // sum_{i<20000} i twice = 2 * 199990000; the reverse-order handlers run in attach order
    "rej_count=40000 sum=399980000 first=19999,19998,19997 last=0",
    'json_len=216 head={"0":1000,"k1":1,"k2":2,"k3":3,"k4":4,"k6":6,"k7 tail=6":56,"k61":61,"k66":66}',
    "set_diff=1,3,4 this=1,2,4",
  ]);
});

test("an unhandled rejection survives the compaction of handled ones", async (t) => {
  const exe = await buildDev(t, UNHANDLED);
  const res = spawnSync(exe, [], { encoding: "utf8" });
  assert.equal(res.stdout, "handled=1000 lost=true\n");
  assert.notEqual(res.status, null, res.signal);
  assert.notEqual(res.status, 0, "the unhandled rejection must terminate the program");
  assert.match(res.stderr, /kept-after-compaction/);
});
