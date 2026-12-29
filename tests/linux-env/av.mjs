import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join, resolve } from "node:path";
import { find, Session } from "./harness.mjs";
import { toolchain } from "../../tools/lib/toolchain.mjs";

const triple = (process.arch === "arm64" ? "aarch64" : "x86_64") + "-unknown-linux-gnu";

export function avSkip(...tools) {
  if (process.platform !== "linux") return "requires Linux";
  for (const tool of tools) if (!find(tool)) return "NOT RUN: no " + tool;
  // lith build refuses a media program without it. It is built by hand.
  const lib = join(toolchain().libDir, "liblapis_av.so");
  if (!existsSync(lib)) return `NOT RUN: no liblapis_av.so (${lib}, docs/platforms/media.md)`;
  return false;
}
export async function media(t, exe, handler, timeout = 30000) {
  const lib = [join(dirname(exe), "liblapis_av.so"), process.env.LAPIS_AV_LIB,
    process.env.LITH_HOME && join(process.env.LITH_HOME, "lib/lith", triple, "liblapis_av.so")].find(p => p && existsSync(p));
  if (!lib) { t.skip("NOT RUN: no liblapis_av.so (beside the executable, LAPIS_AV_LIB, the toolchain prefix)"); return; }
  const session = new Session();
  t.after(() => session.stop());
  session.env.LAPIS_AV_LIB = resolve(lib);
  const ranges = [];
  const server = createServer((req, res) => {
    ranges.push(req.headers.range);
    handler(req, res);
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  async function run(...args) {
    const child = spawn(exe, [url, ...args], { env: session.env, timeout });
    session.children.push(child);
    let stdout = "", stderr = "";
    child.stdout.on("data", b => { stdout += b; });
    child.stderr.on("data", b => { stderr += b; });
    const [code] = await once(child, "close");
    if (stderr) process.stderr.write(stderr); // also when the program ends well: a refused window is only told here
    assert.equal(code, 0, stderr + stdout);
    assert.ok(ranges.length > 0 && ranges.every(v => /^bytes=\d+-\d*$/.test(v)), JSON.stringify(ranges));
    return stdout;
  }
  return { session, run, ranges };
}
