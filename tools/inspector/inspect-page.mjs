// Shared launch for headless Lapis page tests.
import { toolchain } from "../lib/toolchain.mjs";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { connect, until } from "./inspector-client.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { probeDir, probeProject } from "./probe-project.mjs";

const lith = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const { prefix: home } = toolchain();
/** The program waits for a debugger; `err()` is what the driver wrote. */
export async function launchPage(t, source, display) {
  const dir = probeDir("inspect-dom");
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "inspect-dom", type: "module", dependencies: { "@lapisui/core": "file:../.." },
    lith: { macros: { "@lapisui/compiler": {} } },
  }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, "tsconfig.json");
  writeFileSync(project, JSON.stringify({ files: ["main.tsx"] }));
  // The page sources read renderer internals (@lapisui/core/native, @lapisui/core/native-test), which is sealed from apps.
  probeProject(dir);
  writeFileSync(join(dir, "main.tsx"), source);
  const child = spawn(nativeLith(), ["dev", "--inspect-brk=0",
    "--project", project, "--jobs", "4"],
  { cwd: lith, env: { ...process.env, LITH_HOME: home, LITH_UI_WINDOW: "0", ...display }, detached: true, stdio: ["ignore", "inherit", "pipe"] });
  let err = "";
  child.stderr.on("data", b => { err += b; process.stderr.write(b); });
  t.after(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} });
  const alive = () => assert.equal(child.exitCode, null, err);
  const ws = await until(t.signal, () => { alive(); return err.match(/Debugger listening on ws:\/\/(127\.0\.0\.1:\d+)\/node/)?.[1]; });
  const page = (await (await fetch("http://" + ws + "/json/list", { signal: t.signal })).json()).find(p => p.type === "page");
  assert.ok(page, "an inspected Lapis program advertises a page target");
  return { page, dir, alive, err: () => err };
}

export async function startPage(t, source, display) {
  const { page, dir, alive, err } = await launchPage(t, source, display);
  const c = await connect(page.webSocketDebuggerUrl, t.signal);
  t.after(() => c.close());
  await c.call("Runtime.enable");
  await c.call("Debugger.enable");
  await c.call("DOM.enable");
  await c.call("Overlay.enable");
  await c.call("Runtime.runIfWaitingForDebugger");
  await until(t.signal, () => { alive(); return err().includes("[probe] ready"); });

  return { c, dir, output: err };
}
