// Separate process startup from the time taken by the stateless CLI command.
// Run from the repository root. NATIVE=1 measures a native client against a native server.
import "../../packages/host-node/src/ts-loader.mjs";
import { runCli } from "../../packages/compiler/src/driver/cli.ts";
import { createNodeCliHost } from "../../packages/host-node/src/cli-host.mjs";
import { until } from "../inspector/inspector-client.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";

const bin = nativeLith();
const dir = mkdtempSync(join(tmpdir(), "resident-"));
const file = join(dir, "app.ts");
writeFileSync(file, 'setInterval(() => console.log(1), 200);');
writeFileSync(join(dir, "package.json"), '{"name":"resident","type":"module","main":"app.ts"}');
const dev = spawn(bin, ["dev", file, "--jobs", "2"], { stdio: ["ignore", "ignore", "inherit"] });
const exit = once(dev, "exit");
const host = createNodeCliHost();
host.cwd = () => dir;
host.openChecker = () => { throw Error("resident query opened a new frontend"); };
let output = "";
host.stdout = s => { output += s; };
async function sample(label, n, execute) {
  const times = [];
  for (let i = 0; i <= n; i++) {
    const start = performance.now();
    const reply = JSON.parse(await execute());
    const elapsed = performance.now() - start;
    assert.equal(reply.status, 0);
    assert.equal(reply.result.resident, true);
    if (i) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  console.log(label, { n, p50: times[Math.ceil(.5*n)-1], p95: times[Math.ceil(.95*n)-1], max: times.at(-1) });
}
try {
  await until(AbortSignal.timeout(120000), () => {
    assert.equal(dev.exitCode, null);
    return existsSync(join(dir, ".lith/dev.json"));
  });
  const status = JSON.parse(execFileSync(bin, ["inspect", "status", "--json"],
    { cwd: dir, encoding: "utf8", timeout: 60000 }));
  assert.equal(status.status, 0);
  assert.equal(status.result.revision, 0);
  await sample("runCli ms", 100, async () => {
    output = "";
    assert.equal(await runCli(host, ["check", "--json"]), 0, output);
    return output;
  });
  await sample("spawn + check ms", 5, () => execFileSync(bin, ["check", "--json"],
    { cwd: dir, encoding: "utf8", timeout: 60000 }));
} finally {
  if (dev.exitCode === null && dev.signalCode === null) dev.kill();
  await exit;
  rmSync(dir, { recursive: true, force: true });
}
