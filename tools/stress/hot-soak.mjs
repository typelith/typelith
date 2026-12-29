// Exercise the real file watcher, compiler, remote linker and executor.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { nativeLith } from "../lib/native-lith.mjs";
import { stopGroup } from "../../packages/compiler/test/support/process-group.mjs";

const edits = Number(process.argv[2] ?? 10_000);
assert.ok(Number.isSafeInteger(edits) && edits > 0);
const lith = nativeLith();
const dir = mkdtempSync(join(realpathSync(tmpdir()), "hot-soak-"));
const source = join(dir, "value.ts");
const edit = i => writeFileSync(source, `export function value(): number { return ${i}; }\n`);
const main = join(dir, "main.ts");
const start = performance.now();
let child, timeout;
try {
  writeFileSync(join(dir, "package.json"), '{"name":"hot-soak","type":"module"}');
  edit(0);
  writeFileSync(main, `import { value } from "./value.js";
let last = -1;
setInterval(() => {
  const n = value();
  if (n !== last) { last = n; console.error("observed=" + n); }
}, 2);
`);
  child = spawn(lith, ["watch", "--run", main, "--jobs", "2", "--no-line-tables", "--cache-dir", join(dir, "cache")],
    { detached: true, stdio: ["ignore", "inherit", "pipe"] });
  let editNo = 0, ready = false, observed = false, applied = 0, revision = 0, remaining = Infinity;
  const lines = createInterface({ input: child.stderr });
  const arm = () => {
    clearTimeout(timeout);
    timeout = setTimeout(() => lines.close(), editNo === 0 ? 120_000 : 30_000);
  };
  arm();
  for await (const line of lines) {
    if (line === "[hot-ready]") {
      assert.equal(ready, false, "executor replaced");
      ready = true;
    } else if (line.startsWith("observed=")) {
      assert.equal(line, "observed=" + editNo);
      assert.equal(observed, false, "duplicate notification");
      observed = true;
    } else if (line.startsWith("[hot-revision] ")) {
      const event = JSON.parse(line.slice(15));
      assert.equal(event.decision, "apply", line);
      assert.equal(event.code, "HOT_APPLIED", line);
      assert.ok(event.revision > revision && event.files.includes(source), line);
      revision = event.revision;
      assert.equal(++applied, editNo);
      assert.ok(Number.isSafeInteger(event.arenaRemaining) && event.arenaRemaining >= 0 && event.arenaRemaining < remaining, line);
      remaining = event.arenaRemaining;
    } else {
      console.error(line);
      assert.doesNotMatch(line, /\[hot-(restart|rollback)\]/);
    }
    if (!ready || !observed || applied !== editNo) continue;
    if (editNo === 1 || editNo % 500 === 0 || editNo === edits) {
      const rss = execFileSync("ps", ["-axo", "pgid=,rss="], { encoding: "utf8" });
      const groupRssKiB = rss.trim().split("\n").reduce((sum, row) => {
        const [group, size] = row.trim().split(/\s+/).map(Number);
        return group === child.pid ? sum + size : sum;
      }, 0);
      assert.ok(groupRssKiB > 0);
      console.log(JSON.stringify({ applied, revision, groupRssKiB, arenaRemaining: remaining, elapsedMs: Math.round(performance.now() - start) }));
    }
    if (editNo === edits) break;
    observed = false;
    edit(++editNo);
    arm();
  }
  assert.ok(applied === edits && observed, `watch exited or timed out after ${applied}/${edits} commits, observed=${observed}`);
} finally {
  clearTimeout(timeout);
  if (child?.pid && child.exitCode === null && child.signalCode === null) await stopGroup(child);
  rmSync(dir, { recursive: true, force: true });
}
