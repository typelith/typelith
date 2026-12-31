// Proves that a Temporal program that does not use
// ZonedDateTime (or time-zone lookups) links zero jiff::tz / IANA zone resolver symbols,
// whereas a ZonedDateTime program links them (positive control). Tested in dev and release.
//
// Avoids console.log (and lith:fs) because object inspection / Object.assign calls
// objectGetOwn (OPEN_STATICS, see e2e-std-reachability.test.mjs), which retains every
// static method of live classes (including Duration.compare). Likewise, Instant.toString({timeZone})
// and Duration.{compare,round,total}({relativeTo}) need compiler sigHash overload splitting
// to prune zone lookups on those methods when those
// options are absent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";

const cwd = fileURLToPath(new URL("../../../", import.meta.url));

const NO_ZDT_SRC = `
const pd = new Temporal.PlainDate(2024, 1, 31).with({ month: 2 }).add({ days: 5 });
const pt = new Temporal.PlainTime(12, 30, 45).with({ minute: 15 });
const pdt = pd.toPlainDateTime(pt);
const ym = pd.toPlainYearMonth().add({ months: 2 });
const md = pd.toPlainMonthDay().with({ day: 10 });
const diff = pd.until("2024-05-01", { largestUnit: "month" });
const dur = Temporal.Duration.from({ hours: 1, minutes: 30 }).with({ seconds: 15 }).add("PT45S");
const got = [
  pd.toString(),
  pt.toString(),
  pdt.toString(),
  ym.toString(),
  md.toString(),
  diff.toString(),
  dur.toString(),
].join(" ");
if (got !== "2024-03-05 12:15:45 2024-03-05T12:15:45 2024-05 03-10 P1M26D PT1H31M") {
  throw new Error("unexpected: " + got);
}
`;

const WITH_ZDT_SRC = `
const z = Temporal.ZonedDateTime.from("2024-03-10T01:30:00-05:00[America/New_York]");
const next = z.getTimeZoneTransition("next");
const got = z.toString() + " " + (next ? next.toString() : "none");
if (got !== "2024-03-10T01:30:00-05:00[America/New_York] 2024-03-10T03:00:00-04:00[America/New_York]") {
  throw new Error("unexpected: " + got);
}
`;

const TZ_PATTERNS = [
  ["jiff::tz", /jiff::tz::/],
  ["iana/zone resolver", /IanaParser|lith_intl::datetime::(?:resolve_zone|zone_id|zone_offset|zone_transition)|intl_datetime_zone_/],
];

function build(name, source, release, dir) {
  const file = join(dir, `${name}.ts`);
  const bin = join(dir, `${name}.${release ? "release" : "dev"}`);
  writeFileSync(file, source);
  buildProgram([file, "--jobs", "2", ...(release ? ["--release"] : []), "-o", bin], { cwd });
  runProgram(bin, [], { cwd, timeout: 15000 });
  const symbols = execFileSync("nm", ["-C", bin], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n");
  // The program root defines lith_intl_data: a placeholder of one byte, or the ICU data bundle when a data group is reached
  // (m5-native-app.ts intlDataDefs). Mach-O has no sizes of symbols, so it is what lies between this one and the next.
  const at = execFileSync("nm", ["-n", bin], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n").map(line => line.trim().split(/\s+/)).filter(f => f.length === 3);
  const data = at.findIndex(f => f[2] === (process.platform === "darwin" ? "_" : "") + "lith_intl_data"), start = Number("0x" + at[data]?.[0]);
  if (data < 0) throw new Error("no lith_intl_data in " + bin);
  const next = at.slice(data).map(f => Number("0x" + f[0])).find(address => address > start);
  return { symbols, intlBundle: next === undefined || next - start > 4096 };
}

for (const release of [false, true]) {
  const mode = release ? "release" : "dev";
  test(`Temporal without ZonedDateTime excludes time-zone table (${mode})`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "lith-temporal-tz-prune-"));
    try {
      const plain = build("no-zdt", NO_ZDT_SRC, release, dir);
      const zoned = build("with-zdt", WITH_ZDT_SRC, release, dir);
      for (const [label, pattern] of TZ_PATTERNS) {
        const inPlain = plain.symbols.filter((line) => pattern.test(line));
        const inZoned = zoned.symbols.filter((line) => pattern.test(line));
        t.diagnostic(`${mode} ${label}: no-zdt=${inPlain.length} with-zdt=${inZoned.length}`);
        assert.ok(inZoned.length > 0, `positive control missing ${label} in with-zdt (${mode})`);
        assert.deepEqual(inPlain, [], `no-zdt (${mode}) unexpectedly linked ${label}`);
      }
      // Calendar arithmetic links lith-intl code (its shard) but never the ICU data bundle; zone lookups do need data.
      assert.equal(plain.intlBundle, false, `no-zdt (${mode}) linked the ICU data bundle`);
      assert.equal(zoned.intlBundle, true, `with-zdt (${mode}) has no ICU data bundle`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
