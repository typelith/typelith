import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startXvfb } from "../platform-env/xvfb.mjs";

/** An Xvfb that writes down its arguments, and is ready from its start number `from` on. */
function fake(dir, from) {
  const xvfb = join(dir, "Xvfb");
  writeFileSync(xvfb, `#!/bin/sh\necho "$@" >> "${dir}/log"\n[ "$(wc -l < "${dir}/log")" -ge ${from} ] || exit 1\necho 0 >&3\nexec sleep 60\n`, { mode: 0o755 });
  return { xvfb, starts: () => readFileSync(join(dir, "log"), "utf8").trim().split("\n") };
}
const skip = process.platform === "win32" && "needs a shell";

test("a private X server never looks for a display from 0 on, where the desktop is", { skip }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "xvfb-"));
  const { xvfb, starts } = fake(dir.path, 2);
  const { child, display } = await startXvfb({ xvfb });
  child.kill();
  const numbers = starts().map(line => /^:(\d+) -displayfd 3 /.exec(line)?.[1]);
  assert.equal(numbers.length, 2, "the first display was taken");
  for (const n of numbers) assert.ok(Number(n) >= 10000, `display ${n}`);
  assert.equal(display, ":" + numbers[1]);
});

test("an X server that never starts is an error", { skip }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "xvfb-"));
  const { xvfb, starts } = fake(dir.path, 100);
  await assert.rejects(startXvfb({ xvfb }), /exited before it was ready, 5 times/);
  assert.equal(starts().length, 5);
});

const runs = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("an unresponsive X server times out and exits before each retry", { skip }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "xvfb-"));
  const xvfb = join(dir.path, "Xvfb"), log = join(dir.path, "pids");
  writeFileSync(xvfb, `#!/bin/sh
if [ -s "${log}" ] && kill -0 "$(tail -1 "${log}")" 2>/dev/null; then exit 1; fi
echo $$ >> "${log}"
trap '' TERM
exec sleep 0.5
`, { mode: 0o755 });
  await assert.rejects(startXvfb({ xvfb, timeoutMs: 150 }), /timed out before it was ready, 5 times/);
  const pids = readFileSync(log, "utf8").trim().split("\n").map(Number);
  assert.ok(pids.length > 0); // one that is ended at once may not get to write its own
  assert.ok(!pids.some(runs));
});

test("an Xvfb ends when the test that started it is killed, and not before", { skip: process.platform !== "linux" && "Linux only", timeout: 60_000 }, async t => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "xvfb-owned-"));
  const server = join(dir.path, "Xvfb");
  writeFileSync(server, "#!/bin/sh\necho 0 >&3\nexec sleep 600\n", { mode: 0o755 });
  const owner = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", `
    import { startXvfb } from ${JSON.stringify(new URL("../platform-env/xvfb.mjs", import.meta.url).href)};
    for (const detached of [false, true]) {
      const { child, display } = await startXvfb({ xvfb: ${JSON.stringify(server)}, detached });
      console.log(display, child.pid);
    }
    setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => owner.kill("SIGKILL"));
  let text = "";
  for await (const chunk of owner.stdout.setEncoding("utf8").iterator({ destroyOnReturn: false })) if ((text += chunk).split("\n").length > 2) break;
  const started = text.trim().split("\n").map(line => line.split(" "));
  assert.equal(started.length, 2);
  const pids = started.map(([, pid]) => Number(pid));
  t.after(() => { for (const pid of pids) if (runs(pid)) process.kill(pid, "SIGKILL"); });
  await sleep(300);
  assert.deepEqual(pids.map(runs), [true, true], "they run as long as their test");
  owner.kill("SIGKILL");
  await once(owner, "exit");
  for (const end = Date.now() + 10_000; pids.some(runs) && Date.now() < end;) await sleep(20);
  assert.deepEqual(pids.map(runs), [false, false], "nobody is left to end them");
});
