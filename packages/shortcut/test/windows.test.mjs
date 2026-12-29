// @lapisui/shortcut on Windows: test/windows/shortcut-main.ts built with
// `lith build` (dev and release) on Windows runs in the console session.
// PowerShell checks against the real system: while the program holds the chord, user32 RegisterHotKey of the same chord
// fails in another process; keybd_event presses it and the handler runs; after close() the chord is free again.
// Not on Windows or no console user: NOT-RUN with the reason, never a pass.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

import "../../host-node/src/ts-loader.mjs"; // also under a bare `node --test`, as windows-e2e runs it
import { windowsConsole } from "../../../tools/platform-env/windows-console.mjs";

const { parseAccelerator } = await import("../src/host/windows-accelerator.ts");

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const session = windowsConsole();
const cleanup = [];
after(() => {
  session.dispose();
  for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("accelerators map onto RegisterHotKey modifiers and virtual keys", () => {
  assert.deepEqual(parseAccelerator("Alt+ctrl+k"), { modifiers: 3, vk: 0x4b, accelerator: "Ctrl+Alt+K" });
  assert.deepEqual(parseAccelerator("Meta+Shift+F12"), { modifiers: 12, vk: 0x7b, accelerator: "Shift+Meta+F12" });
  assert.deepEqual(parseAccelerator("Ctrl+Space"), { modifiers: 2, vk: 0x20, accelerator: "Ctrl+Space" });
  assert.deepEqual(parseAccelerator("Ctrl+7"), { modifiers: 2, vk: 0x37, accelerator: "Ctrl+7" });
  assert.deepEqual(["Ctrl+Esc", "Ctrl+Return", "Ctrl+Left", "Ctrl+Down"].map(a => parseAccelerator(a).accelerator), ["Ctrl+Escape", "Ctrl+Enter", "Ctrl+ArrowLeft", "Ctrl+ArrowDown"]);
  for (const bad of ["Ctrl+", "Ctrl+Ctrl+K", "Hyper+K", "Ctrl+F25", "Ctrl+é"]) {
    assert.throws(() => parseAccelerator(bad), e => e.code === "UNSUPPORTED_OPTION", bad);
  }
});

const PS = String.raw`
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class K {
  [DllImport("user32.dll", SetLastError = true)] public static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
  [DllImport("user32.dll")] public static extern bool UnregisterHotKey(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Chord(byte key) {
    byte[] mods = { 0x11, 0x12, 0x10 };
    foreach (var m in mods) keybd_event(m, 0, 0, UIntPtr.Zero);
    keybd_event(key, 0, 0, UIntPtr.Zero); keybd_event(key, 0, 2, UIntPtr.Zero);
    Array.Reverse(mods); foreach (var m in mods) keybd_event(m, 0, 2, UIntPtr.Zero);
  }
}
'@
$out = Join-Path $dir 'held.out'
$p = Start-Process -FilePath $exe -ArgumentList 'Ctrl+Alt+Shift+F9', '20000' -RedirectStandardOutput $out -PassThru -WindowStyle Hidden
$t0 = Get-Date
while (-not ((Test-Path $out) -and (Get-Content $out -Raw) -match 'registered|error') -and ((Get-Date) - $t0).TotalSeconds -lt 20) { Start-Sleep -Milliseconds 100 }
"truth-held " + (-not [K]::RegisterHotKey([IntPtr]::Zero, 77, 0x4007, 0x78))
[K]::Chord(0x78)
$p.WaitForExit(25000) | Out-Null
Get-Content $out
$free = [K]::RegisterHotKey([IntPtr]::Zero, 78, 0x4007, 0x78)
"truth-free " + $free
if ($free) { [K]::UnregisterHotKey([IntPtr]::Zero, 78) | Out-Null }
[K]::RegisterHotKey([IntPtr]::Zero, 79, 0x4007, 0x79) | Out-Null
& $exe 'Ctrl+Alt+Shift+F10' 1000
[K]::UnregisterHotKey([IntPtr]::Zero, 79) | Out-Null
& $exe 'Ctrl+K' app
& $exe 'Hyper+K' 1000
`;

for (const mode of ["dev", "release"]) {
  test(`a lith program holds and receives a real global hotkey through @lapisui/shortcut (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/shortcut-main.ts"), "shortcut", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS);
    assert.equal(r.status, 0, r.stdout);
    assert.deepEqual(r.stdout.trim().split("\n").map(l => l.trimEnd()), [
      "truth-held True",
      "registered Ctrl+Alt+Shift+F9",
      "pressed 1",
      "closed",
      "truth-free True",
      "error SYSTEM_POLICY", // the chord another process holds
      "app Ctrl+K true", // scope "app" (default) registers and closes cleanly on Windows
      "error UNSUPPORTED_OPTION",
    ]);
  });
}

function buildAppWindowProgram(mode) {
  const prefix = join(LITH, "out", "toolchain", "x86_64-pc-windows-msvc");
  if (!existsSync(join(prefix, "lib", "lith", "x86_64-pc-windows-msvc", "manifest.json"))) {
    return { skip: `NOT-RUN: Windows toolchain prefix with Lapis shards not found at ${prefix}` };
  }
  const dir = mkdtempSync(join(PKG, "test", ".win-app-"));
  cleanup.push(dir);
  writeFileSync(join(dir, "main.ts"), readFileSync(resolve(PKG, "test/windows/app-window-main.ts"), "utf8"));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
    compilerOptions: {
      lib: ["esnext", "lith.web", "lith", "lith.ffi"],
      customConditions: ["typelith", "lith"],
      allowImportingTsExtensions: true,
    },
    files: ["main.ts"],
  }));
  const exe = join(dir, "app-shortcut.exe");
  const env = { ...process.env, LITH_CACHE_DIR: process.env.LITH_CACHE_DIR ?? join(dir, "cache") };
  const r = spawnSync(nativeLith(), ["build",
    "--project", join(dir, "tsconfig.json"), `--${mode}`, "-o", exe, "--jobs", "1"], { encoding: "utf8", env, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`lith build --${mode} failed:\n${r.stdout}\n${r.stderr}`);
  return { exe };
}

const PS_APP = String.raw`
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public struct PT { public int X; public int Y; }
public struct RC { public int Left; public int Top; public int Right; public int Bottom; }
public static class W {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RC rc);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref PT pt);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static void Click(int x, int y) {
    SetCursorPos(x, y);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static void CtrlAlt(byte key) {
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(key, 0, 0, UIntPtr.Zero);
    keybd_event(key, 0, 2, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
  }
}
'@
function Wait-Match($path, $pattern, $sec = 20) {
  $t0 = Get-Date
  while (((Get-Date) - $t0).TotalSeconds -lt $sec) {
    if (Test-Path $path) {
      $txt = Get-Content $path -Raw -EA SilentlyContinue
      if ($txt -match $pattern) { return $Matches }
    }
    Start-Sleep -Milliseconds 50
  }
  $cur = if (Test-Path $path) { Get-Content $path -Raw -EA SilentlyContinue } else { '<missing>' }
  throw ("timeout waiting for " + $pattern + "; output: " + $cur)
}
$out = Join-Path $dir 'app.out'
$err = Join-Path $dir 'app.err'
$env:LITH_UI_WINDOW = '1'
$env:LITH_UI_RENDERER = 'reference'
$env:LITH_E2E_OUT = $dir
$p = Start-Process -FilePath $exe -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
try {
  $m = Wait-Match $out 'ready (\d+) Ctrl\+Alt\+K Ctrl\+Alt\+T' 25
  $hwnd = [IntPtr][int64]$m[1]
  if ($hwnd -eq [IntPtr]::Zero) { throw "HWND was 0" }
  [W]::ShowWindow($hwnd, 5) | Out-Null
  [W]::SetForegroundWindow($hwnd) | Out-Null
  Start-Sleep -Milliseconds 150
  $rc = New-Object RC
  [W]::GetClientRect($hwnd, [ref]$rc) | Out-Null
  $pt = New-Object PT
  [W]::ClientToScreen($hwnd, [ref]$pt) | Out-Null
  $cx = $pt.X + [int]($rc.Right / 2)
  $btnY = $pt.Y + [int]($rc.Bottom / 4)
  $inpY = $pt.Y + [int](($rc.Bottom * 3) / 4)

  [W]::Click($cx, $btnY)
  Wait-Match $out 'focus button' 10 | Out-Null

  [W]::CtrlAlt(0x4A) # Ctrl+Alt+J (wrong key)
  Start-Sleep -Milliseconds 100
  [W]::CtrlAlt(0x4B) # Ctrl+Alt+K (matches)
  Wait-Match $out 'activated k 1' 10 | Out-Null

  [W]::Click($cx, $inpY)
  Wait-Match $out 'focus input' 10 | Out-Null
  [W]::CtrlAlt(0x4B) # suppressed in <Input> (allowInTextInput=false)
  Start-Sleep -Milliseconds 100
  [W]::CtrlAlt(0x54) # Ctrl+Alt+T (fires in <Input>, allowInTextInput=true)
  Wait-Match $out 'activated t 1' 10 | Out-Null

  Set-Content -Path (Join-Path $dir 'close-k') -Value ''
  Wait-Match $out 'closed k' 10 | Out-Null
  [W]::Click($cx, $btnY)
  Wait-Match $out 'focus button[\s\S]*focus input[\s\S]*focus button' 10 | Out-Null
  [W]::CtrlAlt(0x4B) # regK closed -> must not fire
  Start-Sleep -Milliseconds 100
  [W]::CtrlAlt(0x54) # regT still active -> fires
  Wait-Match $out 'activated t 2' 10 | Out-Null

  Set-Content -Path (Join-Path $dir 'stop') -Value ''
  $p.WaitForExit(20000) | Out-Null
} finally {
  if (-not $p.HasExited) { $p.Kill() }
}
Get-Content $out -EA SilentlyContinue
$e = Get-Content $err -Raw -EA SilentlyContinue
if ($e) { "STDERR: $e" }
`;

for (const mode of ["dev", "release"]) {
  test(`app shortcuts fire in a real focused Lapis Win32 window: text input guard and close (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = buildAppWindowProgram(mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS_APP, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    assert.ok(lines.some(l => /^ready [1-9]\d* Ctrl\+Alt\+K Ctrl\+Alt\+T$/.test(l)), r.stdout);
    assert.ok(lines.includes("activated k 1"), r.stdout);
    assert.ok(!lines.includes("activated k 2"), "closed or text-input-guarded K must not fire a second time:\n" + r.stdout);
    assert.ok(lines.includes("activated t 1"), r.stdout);
    assert.ok(lines.includes("activated t 2"), r.stdout);
    assert.ok(lines.includes("closed k"), r.stdout);
    assert.ok(lines.includes("done 1 2"), r.stdout);
  });
}

test("Windows HotkeyThread rejects pending replies on worker exit/error and skips live IDs on wrap", async () => {
  const workers = [];
  const posted = [];
  globalThis.__lithTestWinHotkey = { workers, posted };
  const workerStub = "data:text/javascript," + encodeURIComponent(`
    export class Worker {
      #listeners = new Map();
      constructor() { globalThis.__lithTestWinHotkey.workers.push(this); }
      on(ev, fn) {
        let arr = this.#listeners.get(ev);
        if (!arr) { arr = []; this.#listeners.set(ev, arr); }
        arr.push(fn);
        return this;
      }
      emit(ev, val) {
        for (const fn of [...(this.#listeners.get(ev) ?? [])]) fn(val);
      }
    }
  `);
  const genStub = "data:text/javascript," + encodeURIComponent(`
    export function PostThreadMessageW(thread, msg, wParam, lParam) {
      globalThis.__lithTestWinHotkey.posted.push({ thread, msg, id: Number(wParam), lParam: Number(lParam) });
      return 1;
    }
  `);
  const appStub = "data:text/javascript," + encodeURIComponent(`
    export async function registerAppShortcut() { throw new Error("unexpected app scope"); }
  `);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "lith:worker") return { url: workerStub, shortCircuit: true };
      if (specifier === "./app.js" && context.parentURL?.includes("/shortcut/src/host/windows.ts")) {
        return { url: appStub, shortCircuit: true };
      }
      if (specifier === "../gen/windows.gen.js" && context.parentURL?.includes("/shortcut/src/host/windows.ts")) {
        return { url: genStub, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    const winUrl = new URL("../src/host/windows.ts?test=wp20-4", import.meta.url);
    const { registerShortcut } = await import(winUrl.href);

    // 1) Worker exits while a register request is pending -> must reject promptly, not hang.
    const p1 = registerShortcut("Ctrl+Alt+K", () => {}, { scope: "global" });
    const w1 = workers.at(-1);
    assert.ok(w1);
    w1.emit("message", { type: "ready", id: 101 });
    await new Promise((r) => setTimeout(r, 10));
    w1.emit("exit", 1);
    const r1 = await Promise.race([
      p1.then(() => "resolved", (e) => e),
      new Promise((r) => setTimeout(() => r("timeout"), 200)),
    ]);
    assert.notEqual(r1, "timeout", "pending reply must reject when worker exits");
    assert.equal(r1.code, "INTERNAL");

    // 2) Worker emits "error" while a register request is pending -> must reject promptly.
    const p2 = registerShortcut("Ctrl+Alt+J", () => {}, { scope: "global" });
    const w2 = workers.at(-1);
    assert.notEqual(w2, w1);
    w2.emit("message", { type: "ready", id: 102 });
    await new Promise((r) => setTimeout(r, 10));
    w2.emit("error", new Error("worker crashed"));
    const r2 = await Promise.race([
      p2.then(() => "resolved", (e) => e),
      new Promise((r) => setTimeout(() => r("timeout"), 200)),
    ]);
    assert.notEqual(r2, "timeout", "pending reply must reject when worker errors");
    assert.equal(r2.code, "INTERNAL");

    // 3) Wrap past 0xbfff must NOT reuse an active handler ID.
    let firstHits = 0;
    const regKeepP = registerShortcut("Ctrl+Alt+A", () => { firstHits++; }, { scope: "global" });
    const w3 = workers.at(-1);
    w3.emit("message", { type: "ready", id: 103 });
    await new Promise((r) => setTimeout(r, 10));
    const keepId = posted.at(-1).id;
    w3.emit("message", { type: "registered", id: keepId, error: 0 });
    const regKeep = await regKeepP;

    // Advance nextId all the way around 0xbfff (register & fail-reply so handlers stays small, keeping only keepId alive).
    for (let i = 0; i < 0xbfff; i++) {
      const p = registerShortcut("Ctrl+Alt+B", () => {}, { scope: "global" });
      await Promise.resolve();
      const sentId = posted.at(-1).id;
      assert.notEqual(sentId, keepId, `wrapped nextId collided with live id ${keepId} at step ${i}`);
      w3.emit("message", { type: "registered", id: sentId, error: 1409 });
      await assert.rejects(p, { code: "SYSTEM_POLICY" });
    }
    w3.emit("message", { type: "pressed", id: keepId });
    assert.equal(firstHits, 1, "original live handler must remain intact after wrap");
    const closeP = regKeep.close();
    await Promise.resolve();
    w3.emit("message", { type: "unregistered", id: keepId, error: 0 });
    await closeP;

    // 4) If stopIfIdle() is triggered while #thread === 0 (or ready arrives after stop), WM_QUIT is never sent to thread 0
    // and is posted to the real worker thread ID as soon as "ready" arrives.
    posted.length = 0;
    const p4 = registerShortcut("Ctrl+Alt+Z", () => {}, { scope: "global" });
    const w4 = workers.at(-1);
    assert.notEqual(w4, w3);
    assert.equal(posted.some((m) => m.thread === 0), false);
    w4.emit("message", { type: "ready", id: 404 });
    await Promise.resolve();
    const zId = posted.at(-1).id;
    w4.emit("message", { type: "registered", id: zId, error: 1409 });
    await assert.rejects(p4, { code: "SYSTEM_POLICY" });
    assert.equal(posted.some((m) => m.thread === 0), false, "must never post WM_QUIT to thread 0");
    assert.ok(posted.some((m) => m.thread === 404 && m.msg === 0x0012), "must post WM_QUIT to worker thread 404");
  } finally {
    hook.deregister();
    delete globalThis.__lithTestWinHotkey;
  }
});
