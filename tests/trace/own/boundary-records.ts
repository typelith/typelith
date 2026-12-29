// Rust ↔ TS records: the lith:fs stats / dirents / Node error texts, lith:process results, lith:crypto
// algorithm names and the Intl parts / segments / locale records cross as named classes; the observable values are
// unchanged (expected is Node: node:fs, node:child_process, node:crypto, V8's Intl). Files in out/tmp/boundary-records/.
import * as fs from "lith:fs";
import * as process from "lith:process";
import { createHash, digest, toHex } from "lith:crypto";

const dir = "out/tmp/boundary-records";
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(`${dir}/sub`, { recursive: true });

function attempt(label: string, f: () => void): void {
  try {
    f();
    console.log(label, "ok");
  } catch (e) {
    console.log(label, e instanceof TypeError ? "TypeError" : e instanceof Error ? "Error" : "?", (e as Error).message);
  }
}

// ---- lith:fs: stats, dirents in UTF-16 order, error texts -------------------------------------------------------
fs.writeFileSync(`${dir}/b.txt`, "hello");
fs.writeFileSync(`${dir}/\u{1F600}`, "");
fs.writeFileSync(`${dir}/～`, "");
fs.writeFileSync(`${dir}/A`, "x");
const st = fs.statSync(`${dir}/b.txt`)!;
console.log("stat", st.size, st.isFile(), st.isDirectory(), st.isSymbolicLink(), (st.mode & 0o170000) === 0o100000, st.nlink >= 1,
  st.mtimeMs > 0, st.mtimeMs <= Date.now() + 1000);
const sd = fs.statSync(`${dir}/sub`)!;
console.log("stat dir", sd.isFile(), sd.isDirectory());
console.log("readdir", fs.readdirSync(dir).sort().map((n) => n.codePointAt(0)!.toString(16)).join(","));
for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) console.log("entry", e.name.codePointAt(0)!.toString(16), e.isFile(), e.isDirectory(), e.isSymbolicLink());
attempt("stat missing", (): void => { fs.statSync(`${dir}/nope`); });
attempt("stat nul", (): void => { fs.statSync(`${dir}/a\u0000b`); });
attempt("read nul", (): void => { fs.readFileSync(`${dir}/x\u0000`); });
attempt("write nul", (): void => { fs.writeFileSync(`${dir}/x\u0000y`, "z"); });
attempt("read long nul", (): void => { fs.readFileSync("p".repeat(140) + "\u0000"); });
attempt("readdir file", (): void => { fs.readdirSync(`${dir}/b.txt`); });

// ---- lith:process: results and stdio modes ----------------------------------------------------------------------
const td = new TextDecoder();
const r1 = process.spawnSync("sh", ["-c", "printf out; printf err >&2; exit 5"], { stdio: ["ignore", "pipe", "pipe"] });
console.log("spawn", r1.status, r1.signal, td.decode(r1.stdout), td.decode(r1.stderr), r1.pid > 0);
const r2 = process.spawnSync("sh", ["-c", "kill -TERM $$"]);
console.log("signal", r2.status, r2.signal);
const r3 = process.spawnSync("sh", ["-c", "printf quiet"], { stdio: ["pipe", "ignore", "pipe"] });
console.log("ignored", r3.status, r3.stdout.length);

// ---- lith:crypto: algorithms by name ----------------------------------------------------------------------------
for (const a of ["sha1", "SHA-256", "sha384", "SHA-512"] as const) {
  console.log("digest", a, Array.from(digest(a, "abc")).slice(0, 6).join(","));
}
const h = createHash("SHA-384");
h.update("a");
h.update("bc");
console.log("hash", toHex(h.digest()).slice(0, 16));

// ---- Intl: parts, segments, locale fields, display names --------------------------------------------------------
const nf = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumSignificantDigits: 3, roundingPriority: "lessPrecision" });
console.log("number", nf.format(1234.5678), JSON.stringify(nf.formatToParts(-0.5)));
console.log("number resolved", nf.resolvedOptions().locale, nf.resolvedOptions().numberingSystem, nf.resolvedOptions().roundingPriority);
const df = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
console.log("date", JSON.stringify(df.formatToParts(Date.UTC(2024, 1, 29, 13, 5))));
console.log("date resolved", df.resolvedOptions().timeZone, df.resolvedOptions().hourCycle);
const seg = new Intl.Segmenter("en", { granularity: "word" });
for (const s of seg.segment("Hi, you 2!")) console.log("segment", JSON.stringify(s.segment), s.index, s.isWordLike);
const loc = new Intl.Locale("en-Latn-US", { calendar: "gregory", hourCycle: "h12", numeric: true, caseFirst: "upper" });
console.log("locale", loc.baseName, loc.language, loc.script, loc.region, loc.calendar, loc.hourCycle, loc.numeric, loc.caseFirst,
  loc.collation, loc.numberingSystem);
const dn = new Intl.DisplayNames("en", { type: "region" });
console.log("display", dn.of("DE"), dn.of("ZZ"));
attempt("display invalid", (): void => { dn.of("1"); });
console.log("list", JSON.stringify(new Intl.ListFormat("en", { type: "disjunction" }).formatToParts(["a", "b", "c"])));
console.log("relative", JSON.stringify(new Intl.RelativeTimeFormat("en").formatToParts(-2, "day")));
