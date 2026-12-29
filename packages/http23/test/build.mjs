// Builds the native test program once per mode and runs its cases.
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rustTriple } from "../../compiler/src/driver/project/prefix.ts";
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

const cwd = resolve(import.meta.dirname, "../../..");
let prefix;

/** @returns {{ exe: string, dir: string, done(): void }} a directory of its own with the program in it */
export function program(mode, project = "packages/http23/test/program/tsconfig.json") {
  prefix ??= execFileSync(process.execPath, ["tools/lith-native.mjs", "prefix"], { cwd, encoding: "utf8" }).trim();
  const dir = mkdtempSync(join(tmpdir(), "h23-"));
  const exe = join(dir, "main");
  buildProgram(["--" + mode,
    "--lib", join(prefix, "lib/lith", rustTriple(process.platform, process.arch), "liblith.a"),
    "--project", project, "-o", exe], { cwd, env: { ...process.env, LITH_HOME: prefix } });
  return { exe, dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Runs one case to its end; rejects with its output unless it exits with 0. */
export function run(exe, args, { timeout = 120000 } = {}) {
  return new Promise((done, failed) => {
    const child = spawn(exe, args, { timeout, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err += d; });
    child.on("error", failed);
    child.on("close", (code, signal) => code === 0 ? done({ out, err }) : failed(new Error(`${args.join(" ")}: exit ${code ?? signal}\n${out}\n${err}`)));
  });
}

/** Starts a case that prints "ready"; `stop` ends it with SIGTERM and gives its output. */
export async function serve(exe, args) {
  const child = spawn(exe, args, { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  const closed = new Promise(done => child.on("close", (code, signal) => done(code ?? signal)));
  await new Promise((done, failed) => {
    child.stdout.on("data", d => { out += d; if (out.includes("ready")) done(); });
    closed.then(code => failed(new Error(`${args.join(" ")} ended with ${code} before it was ready`)));
  });
  return { pid: child.pid, closed, out: () => out, stop: async () => { child.kill("SIGTERM"); return { code: await closed, out }; } };
}
