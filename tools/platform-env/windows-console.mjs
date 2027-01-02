// The Windows program tests of the @lapisui/* packages: on a Windows host, build a
// package's test program with `lith build` (dev or release) and run a PowerShell script in the console session of the
// logged-on user. The clipboard, hotkeys, the notification area and the Credential Manager need that user's desktop and
// logon session, which an OpenSSH session does not have: the script runs through
// winvm-interactive.ps1 (a one-shot scheduled task with an interactive principal). Run `node --test packages/<pkg>/test/windows.test.mjs` in the VM.
//
//   const session = windowsConsole();          // { skip: false | "NOT-RUN: …" }
//   test("…", { skip: session.skip }, async () => {
//     const { exe, skip } = await session.buildProgram(PKG, main, "clipboard", "dev");
//     if (skip) return t.skip(skip);              // this checkout cannot build dev programs for Windows at all
//     const r = session.run(`& '${exe}' read`);  // { status, stdout }
//   });
//
// Not Windows, or no console user: NOT-RUN with the reason, never a pass.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import "../../packages/host-node/src/ts-loader.mjs"; // also where a test file is run by `node --test` alone
import { nativeLith } from "../lib/native-lith.mjs";

const LITH = resolve(import.meta.dirname, "../..");
/** Runs a script in the console session as a one-shot interactive scheduled task. */
const INTERACTIVE = join(import.meta.dirname, "winvm-interactive.ps1");

function powershell(script, timeoutMs) {
  return spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script],
    { encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 << 20 });
}

function consoleUser() {
  const r = powershell("(Get-CimInstance Win32_ComputerSystem).UserName", 60000);
  return r.status === 0 ? r.stdout.trim() : "";
}

/** The console session, or why it cannot be used. */
export function windowsConsole() {
  let skip = false;
  if (process.platform !== "win32") skip = "NOT-RUN: Windows only";
  else if (consoleUser() === "") skip = "NOT-RUN: no interactive user is logged on to the console";
  const cleanup = [];
  const probes = new Map();
  return {
    skip,
    /**
     * Builds `main` (a program of the package at `pkg`, copied into a scratch project inside it so `@lapisui/<name>`
     * resolves to the package) as `<name>.exe`. lib adds lith.ffi: the Win32 bindings are lith:ffi modules.
     * Returns { exe }, or { skip } (a NOT-RUN reason) when a one-line program cannot be built in `mode` either.
     */
    async buildProgram(pkg, main, name, mode) {
      const build = async (dir, source, exeName) => {
        writeFileSync(join(dir, "main.ts"), source);
        writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
          extends: join(LITH, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
          compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] }, files: ["main.ts"],
        }));
        // A child process per build: one libLLVM per process, as `lith build` itself. --jobs 1 leaves the VM's other
        // vCPUs to the program runs.
        const exe = join(dir, exeName);
        const env = { ...process.env, LITH_CACHE_DIR: process.env.LITH_CACHE_DIR ?? join(dir, "cache") };
        const runBuild = () => spawnSync(nativeLith(), ["build",
          "--project", join(dir, "tsconfig.json"), `--${mode}`, "-o", exe, "--jobs", "1"], { encoding: "utf8", env, maxBuffer: 64 << 20 });
        const r = runBuild();
        return { rc: r.status, exe, log: `exit ${r.status}\n` + (r.stdout ?? "") + (r.stderr ?? "") };
      };
      // Whether this checkout builds `mode` programs for Windows at all (a one-line program): when it cannot, the
      // package test is NOT-RUN with that reason instead of failing on something that is not the package's.
      if (!probes.has(mode)) {
        const dir = mkdtempSync(join(tmpdir(), "lith-probe-"));
        try {
          const r = await build(dir, "console.log(\"probe\");\n", "probe.exe");
          const run = r.rc === 0 ? spawnSync(r.exe, [], { encoding: "utf8", timeout: 30000 }) : undefined;
          probes.set(mode, r.rc !== 0
            ? `NOT-RUN: this checkout cannot build --${mode} programs for Windows (a one-line program: ${r.log.trim().split("\n").slice(0, 2).join(" | ").slice(0, 300)})`
            : run?.stdout !== "probe\n" ? `NOT-RUN: a --${mode} one-line program does not run on this Windows (${run?.status} ${run?.stderr ?? ""})` : true);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      const probe = probes.get(mode);
      if (probe !== true) return { skip: probe };
      const root = mkdtempSync(join(pkg, "test", ".win-"));
      cleanup.push(root);
      const r = await build(root, readFileSync(main), `${name}.exe`);
      if (r.rc !== 0) throw new Error(`lith build --${mode} failed:\n${r.log}`);
      return { exe: r.exe };
    },
    /** Runs PowerShell `ps` in the console session (`$dir` is a scratch directory); returns { status, stdout }. */
    run(ps, timeoutSec = 120) {
      const dir = mkdtempSync(join(tmpdir(), "lith-windows-console-"));
      try {
        const body = join(dir, "body.ps1");
        // UTF-8 both ways: the lith programs print UTF-8, and the output comes back through the wrapper's console.
        writeFileSync(body, `[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$OutputEncoding = [Text.Encoding]::UTF8\n$dir = '${dir}'\nSet-Location $dir\n${ps}\n`);
        const r = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
          `[Console]::OutputEncoding = [Text.Encoding]::UTF8; & '${INTERACTIVE}' -Script '${body}' -TimeoutSec ${timeoutSec}; exit $LASTEXITCODE`],
          { encoding: "utf8", timeout: (timeoutSec + 60) * 1000, maxBuffer: 64 << 20 });
        return { status: r.status, stdout: (r.stdout ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n") + (r.status === 0 ? "" : r.stderr ?? "") };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    /** Removes the scratch projects of buildProgram. */
    dispose() {
      for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true });
    },
  };
}
