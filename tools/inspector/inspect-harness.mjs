// Real child process shared by debugger, profiler and network suites. Every reply and event is checked against the protocol.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { until, openSocket } from "./inspector-client.mjs";
import { TEMP } from "../lib/temp-dir.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { checkEvent, checkResult } from "./cdp-schema.mjs";

export function project(t, name, source, file = "sample.ts") {
  const work = mkdtempDisposableSync(join(TEMP, name + "-"));
  t.after(() => work.remove());
  const dir = work.path;
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, type: "module" }));
  const entry = join(dir, file);
  mkdirSync(dirname(entry), { recursive: true });
  if (source !== undefined) writeFileSync(entry, source);
  return { dir, entry };
}

export async function launch(t, entry, command = [nativeLith()], env = process.env) {
  const [bin, ...args] = command;
  const proc = spawn(bin, [...args, "dev", "--inspect-brk=0", entry, "--jobs", "2"], { env });
  const exit = once(proc, "exit");
  let err = "", out = "";
  proc.stderr.on("data", b => { err += b; process.stderr.write(b); });
  proc.stdout.on("data", b => { out += b; });
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode) proc.kill();
    await exit;
    console.log(out);
  });
  const wait = read => until(t.signal, () => {
    const result = read();
    if (!result) {
      assert.equal(proc.exitCode, null, err);
      assert.equal(proc.signalCode, null, err);
    }
    return result;
  });
  const url = await wait(() => err.match(/Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/node)/)?.[1]);
  return { url, proc, exit, until: wait, stdout: () => out, stderr: () => err };
}

export async function attachTarget(t, entry, consume) {
  const child = await launch(t, entry);
  const packets = [];
  const ws = await openSocket(child.url, t.signal, msg => {
    if (msg.method) checkEvent(msg);
    if (!consume?.(msg)) packets.push(msg);
  });
  t.after(() => ws.close());
  let seq = 0;
  function request(method, params = {}, sessionId) {
    const id = ++seq;
    ws.send(JSON.stringify({ id, method, params, sessionId }));
    return child.until(() => packets.find(m => m.id === id));
  }
  async function call(method, params, sessionId) {
    const msg = await request(method, params, sessionId);
    assert.equal(msg.error, undefined, method + " " + JSON.stringify(msg.error));
    checkResult(method, msg.result);
    return msg.result;
  }
  const event = method => child.until(() => packets.find(m => m.method === method)?.params);
  return { ...child, request, call, packets, event };
}
