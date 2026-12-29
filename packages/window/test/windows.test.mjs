// @lapisui/window on Windows: opens a real Lapis window (LITH_UI_WINDOW=1) in the VM's console session,
// sets a unique title and enables setCaptureProtection(true), verifies GetWindowDisplayAffinity == 0x11
// (WDA_EXCLUDEFROMCAPTURE) from an independent PowerShell Win32 probe of the same HWND, then disables it
// and verifies WDA_NONE (0). Built and run in both dev and release modes.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

import { windowsConsole } from "../../../tools/platform-env/windows-console.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const session = windowsConsole();
const cleanup = [];
after(() => {
  session.dispose();
  for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true });
});

function buildWindowProgram(mode) {
  const dir = mkdtempSync(join(PKG, "test", ".win-"));
  cleanup.push(dir);
  const main = resolve(PKG, "test/windows/window-main.ts");
  writeFileSync(join(dir, "main.ts"), readFileSync(main, "utf8"));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json").replaceAll("\\", "/"),
    compilerOptions: {
      lib: ["esnext", "lith.web", "lith", "lith.ffi"],
      customConditions: ["typelith", "lith"],
      allowImportingTsExtensions: true,
    },
    files: ["main.ts"],
  }));
  const exe = join(dir, "window.exe");
  const env = { ...process.env, LITH_CACHE_DIR: process.env.LITH_CACHE_DIR ?? join(dir, "cache") };
  const args = ["build",
    "--project", join(dir, "tsconfig.json"), `--${mode}`, "-o", exe, "--jobs", "1"];
  const r = spawnSync(nativeLith(), args, { encoding: "utf8", env, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`lith build --${mode} failed:\n${r.stdout}\n${r.stderr}`);
  return exe;
}

const PS = String.raw`
Add-Type -Namespace LithWinTest -Name Native -MemberDefinition '
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindowW(string cls, string title);
  [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint aff);
'
$title = 'lith-capw2-win-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
$out = Join-Path $dir 'win.out'
$err = Join-Path $dir 'win.err'
$env:LITH_UI_WINDOW = '1'
$env:LITH_UI_RENDERER = 'reference'
$p = Start-Process -FilePath $exe -ArgumentList $title, '3000' -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
$found = [IntPtr]::Zero
$t0 = Get-Date
while ($found -eq [IntPtr]::Zero -and ((Get-Date) - $t0).TotalSeconds -lt 15) {
  $found = [LithWinTest.Native]::FindWindowW('LithLapisWindow', $title)
  if ($found -eq [IntPtr]::Zero) { Start-Sleep -Milliseconds 100 }
}
"truth-hwnd " + $found.ToInt64()
$aff = [uint32]0
$ok = $false
if ($found -ne [IntPtr]::Zero) {
  Start-Sleep -Milliseconds 200
  $ok = [LithWinTest.Native]::GetWindowDisplayAffinity($found, [ref]$aff)
}
"truth-affinity " + $ok + " " + $aff
$p.WaitForExit(20000) | Out-Null
Get-Content $out -EA SilentlyContinue
$e = Get-Content $err -Raw -EA SilentlyContinue
if ($e) { "STDERR: $e" }
`;

for (const mode of ["dev", "release"]) {
  test(`@lapisui/window setCaptureProtection enforces SetWindowDisplayAffinity on a real Lapis HWND (${mode})`, { skip: session.skip }, async () => {
    const exe = buildWindowProgram(mode);
    const r = session.run(`$exe = '${exe}'\n` + PS, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const truthHwnd = lines.find(l => l.startsWith("truth-hwnd "));
    const progHwnd = lines.find(l => l.startsWith("hwnd "));
    assert.ok(truthHwnd && progHwnd, r.stdout);
    assert.notEqual(truthHwnd.slice(11), "0", "FindWindowW found the Lapis window:\n" + r.stdout);
    assert.equal(truthHwnd.slice(11), progHwnd.slice(5), "Lapis HWND matches Win32 FindWindowW:\n" + r.stdout);
    assert.ok(lines.includes("truth-affinity True 17"), "PowerShell GetWindowDisplayAffinity == WDA_EXCLUDEFROMCAPTURE (17):\n" + r.stdout);
    assert.ok(lines.includes("on enforced affinity 17"), r.stdout);
    assert.ok(lines.includes("off enforced affinity 0"), r.stdout);
    assert.ok(lines.includes("closed"), r.stdout);
  });
}
