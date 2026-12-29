// Count real accepted sockets. Only the benchmark runs under Lith.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { admit } from "../../lib/joblock.mjs";
import { exec } from "../../lib/exec.mjs";
import { nativeLith } from "../../lib/native-lith.mjs";

admit({ workers: 1, threads: 1 });
const root = fileURLToPath(new URL("../../../", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "fetch-ops-"));
let requests = 0, connections = 0;
const server = createServer((_req, res) => {
  const body = String(requests++);
  res.writeHead(200, { "Content-Length": body.length });
  res.end(body);
});
server.keepAliveTimeout = 60000;
server.on("connection", () => connections++);
try {
  const exe = join(dir, "fetch");
  const build = await exec(nativeLith(), ["build", join(root, "tools/bench/operations/fetch.ts"), "-o", exe, "--dev"], { timeoutMs: 300000 });
  assert.equal(build.status, 0, build.stderr);
  await new Promise((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const { stdout } = await promisify(execFile)(exe, [], {
    timeout: 120000, env: { ...process.env, LITH_FETCH_BENCH_URL: url },
  });
  assert.equal(stdout, "complete\n");
  console.log(JSON.stringify({ requests, connections }));
  assert.deepEqual({ requests, connections }, { requests: 50, connections: 1 });
} finally {
  server.close();
  server.closeAllConnections();
  rmSync(dir, { recursive: true, force: true });
}
