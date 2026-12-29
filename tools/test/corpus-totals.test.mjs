// The pinned per-suite totals fail on a silently dropped vector, program or upstream file.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkTotals } from "../corpus/corpus-ext-totals.mjs";
import { withReferenceNodeOptions } from "../corpus/ref-node-options.mjs";

const lab = join(import.meta.dirname, "..", "..");
function copy(t) {
  const dir = mkdtempSync(join(tmpdir(), "totals-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(lab, "tests/corpus-ext"), join(dir, "tests/corpus-ext"), { recursive: true });
  cpSync(join(lab, "tests/wpt"), join(dir, "tests/wpt"), { recursive: true });
  return dir;
}

test("the committed suites match their pinned totals", () => assert.deepEqual(checkTotals(lab), []));

test("a vector dropped from a program and its .expected is caught by the manifest", t => {
  const dir = copy(t);
  const ts = join(dir, "tests/wpt/webcrypto/wyche-ed25519-invalid.ts"), exp = ts.replace(/\.ts$/, ".expected");
  writeFileSync(ts, readFileSync(ts, "utf8").replace(/\nconsole\.log\(\d+, [^\n]*\);\n$/, "\n"));
  writeFileSync(exp, readFileSync(exp, "utf8").split("\n").slice(0, -2).join("\n") + "\n");
  const problems = checkTotals(dir);
  assert.ok(problems.some(p => /wyche-ed25519-invalid.*manifest pins 64/.test(p)), problems.join("\n"));
});

test("a deleted program, an extra program and a tampered upstream hash are all reported", t => {
  const dir = copy(t);
  rmSync(join(dir, "tests/wpt/webcrypto/wyche-hmac_sha1-invalid.ts"));
  writeFileSync(join(dir, "tests/wpt/webcrypto/wyche-extra.ts"), "console.log(1, 2);\n");
  const sources = join(dir, "tests/wpt/webcrypto/sources.json");
  writeFileSync(sources, readFileSync(sources, "utf8").replace(/("hmac_sha256": ")./, "$10"));
  const problems = checkTotals(dir).join("\n");
  assert.match(problems, /wyche-hmac_sha1-invalid.*missing/);
  assert.match(problems, /wyche-extra.ts: Wycheproof program not in the manifest/);
  assert.match(problems, /hmac_sha256: manifest sha256 differs/);
});

test("the vendored WPT program counts and URL data counts are pinned", t => {
  const dir = copy(t);
  rmSync(join(dir, "tests/wpt/temporal/dst.ts"));
  const url = join(dir, "tests/wpt/url/urltestdata.json");
  writeFileSync(url, JSON.stringify(JSON.parse(readFileSync(url, "utf8")).slice(1)));
  const problems = checkTotals(dir).join("\n");
  assert.match(problems, /tests\/wpt\/temporal: 3 programs, manifest pins 4/);
  assert.match(problems, /urltestdata\.json/);
});

test("Wycheproof really covers invalid and acceptable vectors, not only valid ones", () => {
  const { wycheproof } = JSON.parse(readFileSync(join(lab, "tests/corpus-ext/expected-totals.json"), "utf8"));
  const sum = cls => Object.values(wycheproof.files).reduce((n, f) => n + f.executed[cls], 0);
  assert.ok(sum("valid") > 74, "the old slice ran 74 valid vectors");
  assert.ok(sum("invalid") >= 600 && sum("acceptable") === 29, JSON.stringify([sum("invalid"), sum("acceptable")]));
});

test("reference-only NODE_OPTIONS apply to the callback and are restored", () => {
  const env = { NODE_OPTIONS: "--no-warnings", LITH_REF_NODE_OPTIONS: "--import=x" };
  const seen = withReferenceNodeOptions(() => env.NODE_OPTIONS, env);
  assert.equal(seen, "--no-warnings --import=x");
  assert.equal(env.NODE_OPTIONS, "--no-warnings");
  const bare = { LITH_REF_NODE_OPTIONS: "--a" };
  withReferenceNodeOptions(() => assert.equal(bare.NODE_OPTIONS, "--a"), bare);
  assert.equal("NODE_OPTIONS" in bare, false);
  const none = { NODE_OPTIONS: "--b" };
  assert.equal(withReferenceNodeOptions(() => none.NODE_OPTIONS, none), "--b");
  assert.throws(() => withReferenceNodeOptions(() => { throw Error("x"); }, env), /x/);
  assert.equal(env.NODE_OPTIONS, "--no-warnings");
});
