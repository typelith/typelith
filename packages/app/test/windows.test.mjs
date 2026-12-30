// @lapisui/app on Windows: test/windows/app-main.ts built with
// `lith build` (dev and release) on Windows runs in the console session.
// PowerShell checks: known folders against [Environment]::GetFolderPath, openUrl against a URL scheme the test
// registers under HKCU\Software\Classes (its handler writes the URL it got to a file), autostart against the Run key and
// StartupApproved\Run. Not on Windows or no console user: NOT-RUN with the reason, never a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
$name = [IO.Path]::GetFileNameWithoutExtension($exe)
$want = @{ data = (Join-Path ([Environment]::GetFolderPath('ApplicationData')) $name);
  cache = (Join-Path (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $name) 'Cache');
  temp = (Join-Path ([IO.Path]::GetTempPath().TrimEnd('\')) $name) }
$got = & $exe dirs
$got[0]
$d = ($got[1].Substring(5) | ConvertFrom-Json)
"truth-dirs " + ($d.data -eq $want.data) + " " + ($d.cache -eq $want.cache) + " " + ($d.temp -eq $want.temp)
$scheme = 'lithcapw1' + [guid]::NewGuid().ToString('N').Substring(0, 6)
$seen = Join-Path $dir 'seen.txt'
$key = "HKCU:\Software\Classes\$scheme"
New-Item -Force "$key\shell\open\command" | Out-Null
Set-ItemProperty $key -Name '(default)' -Value "URL:$scheme"
Set-ItemProperty $key -Name 'URL Protocol' -Value ''
Set-ItemProperty "$key\shell\open\command" -Name '(default)' -Value ('powershell.exe -NoProfile -WindowStyle Hidden -Command "Set-Content -LiteralPath ''' + $seen + ''' -Value ''%1''"')
$url = $scheme + '://host/path?q=1'
& $exe open $url
$t0 = Get-Date
while (-not (Test-Path $seen) -and ((Get-Date) - $t0).TotalSeconds -lt 20) { Start-Sleep -Milliseconds 200 }
"truth-opened " + ((Get-Content $seen -ErrorAction SilentlyContinue) -eq $url)
Remove-Item -Recurse -Force $key
& $exe open-file 'C:\Windows\notepad.exe'
& $exe open-file 'file:///C:/Windows/notepad.exe'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$approved = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'
& $exe autostart-on
"truth-run " + ((Get-ItemProperty $run -Name $name).$name -eq ('"' + $exe + '" --hidden "a b"'))
if (-not (Test-Path $approved)) { New-Item -Force $approved | Out-Null }
Set-ItemProperty $approved -Name $name -Type Binary -Value ([byte[]](3,0,0,0,0,0,0,0,0,0,0,0))
& $exe autostart-status
& $exe autostart-on
Remove-ItemProperty $approved -Name $name
& $exe autostart-status
& $exe autostart-off
"truth-run-gone " + ($null -eq (Get-ItemProperty $run -Name $name -ErrorAction SilentlyContinue))
& $exe settings
& $exe badge
& $exe review
$loc = (& $exe locale)
$loc
$locObj = ($loc.Substring(7) | ConvertFrom-Json)
"truth-locale " + ($locObj.language -eq [Globalization.CultureInfo]::CurrentCulture.Name)

# Single-instance named mutex + named pipe IPC
function Forward-ToPrimary([string]$name, [string[]]$second) {
  $pout = Join-Path $dir $name
  $p = Start-Process -FilePath $exe -ArgumentList 'single-primary', '15000' -RedirectStandardOutput $pout -PassThru -WindowStyle Hidden
  $t0 = Get-Date
  while (-not ((Test-Path $pout) -and (Get-Content $pout -Raw) -match 'primary-ready|error') -and ((Get-Date) - $t0).TotalSeconds -lt 10) {
    Start-Sleep -Milliseconds 100
  }
  & $exe single-secondary @second
  $p.WaitForExit(15000) | Out-Null
  Get-Content $pout
}
Forward-ToPrimary "primary.out" @("--from-second", "hello-ipc")
Forward-ToPrimary "primary-default.out" @("default")
# After primary closes, next instance acquires primary again
& $exe single-secondary 'after-close' 'ok'

# Native TaskDialogIndirect alert + confirm automated via UI Automation
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
function Click-DialogButton([string]$msg, [string]$cmdId, [string]$fallbackName) {
  $root = [Windows.Automation.AutomationElement]::RootElement
  $t0 = Get-Date
  while (((Get-Date) - $t0).TotalSeconds -lt 12) {
    $textCond = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $msg)
    $txt = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $textCond)
    if ($txt -ne $null) {
      $walker = [Windows.Automation.TreeWalker]::ControlViewWalker
      $win = $txt
      while ($win -ne $null -and $win.Current.ControlType -ne [Windows.Automation.ControlType]::Window) { $win = $walker.GetParent($win) }
      if ($win -ne $null) {
        $idCond = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::AutomationIdProperty, $cmdId)
        $btn = $win.FindFirst([Windows.Automation.TreeScope]::Descendants, $idCond)
        if ($btn -eq $null) {
          $btnCond = New-Object Windows.Automation.AndCondition(
            (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::Button)),
            (New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $fallbackName))
          )
          $btn = $win.FindFirst([Windows.Automation.TreeScope]::Descendants, $btnCond)
        }
        if ($btn -ne $null) {
          $inv = $null
          if ($btn.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) { $inv.Invoke(); return $true }
        }
      }
    }
    Start-Sleep -Milliseconds 150
  }
  return $false
}

$aMsg = 'lith-alert-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
$aout = Join-Path $dir 'alert.out'
$pa = Start-Process -FilePath $exe -ArgumentList 'alert', $aMsg -RedirectStandardOutput $aout -PassThru
"truth-alert-clicked " + (Click-DialogButton $aMsg 'CommandButton_1' 'OK')
$pa.WaitForExit(10000) | Out-Null
Get-Content $aout

$c1Msg = 'lith-c1-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
$c1out = Join-Path $dir 'c1.out'
$pc1 = Start-Process -FilePath $exe -ArgumentList 'confirm', $c1Msg -RedirectStandardOutput $c1out -PassThru
"truth-confirm-ok-clicked " + (Click-DialogButton $c1Msg 'CommandButton_1' 'OK')
$pc1.WaitForExit(10000) | Out-Null
Get-Content $c1out

$c2Msg = 'lith-c2-' + [guid]::NewGuid().ToString('N').Substring(0, 6)
$c2out = Join-Path $dir 'c2.out'
$pc2 = Start-Process -FilePath $exe -ArgumentList 'confirm', $c2Msg -RedirectStandardOutput $c2out -PassThru
"truth-confirm-cancel-clicked " + (Click-DialogButton $c2Msg 'CommandButton_2' 'Cancel')
$pc2.WaitForExit(10000) | Out-Null
Get-Content $c2out
`;

for (const mode of ["dev", "release"]) {
  test(`a lith program exercises @lapisui/app (dirs, openUrl, autostart, single-instance, TaskDialogIndirect, locale) (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/app-main.ts"), "app", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 180);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const locIdx = lines.findIndex(l => l.startsWith("locale "));
    assert.ok(locIdx >= 0, r.stdout);
    assert.deepEqual(lines.slice(0, locIdx), [
      `info {"id":null,"packaging":"bare"}`,
      "truth-dirs True True True",
      "opened true",
      "truth-opened True",
      "error UNSUPPORTED_OPTION",
      "error UNSUPPORTED_OPTION",
      "autostart enabled",
      "truth-run True",
      "autostart disabled", // turned off by the user in StartupApproved\Run
      "autostart disabled", // and setAutostart(true) does not override that
      "autostart enabled",
      "autostart disabled",
      "truth-run-gone True",
      "error UNSUPPORTED_OS",
      "error NOT_IMPLEMENTED",
      "error NOT_IMPLEMENTED",
    ]);
    assert.deepEqual(lines.slice(locIdx + 1), [
      "truth-locale True",
      "secondary false",
      "primary-ready",
      `activation {"args":["--from-second","hello-ipc"]}`,
      "primary-closed",
      "secondary false",
      "primary-ready",
      `activation {"args":["single-secondary","default"]}`,
      "primary-closed",
      "secondary true",
      "truth-alert-clicked True",
      "alert-ok",
      "truth-confirm-ok-clicked True",
      "confirm true",
      "truth-confirm-cancel-clicked True",
      "confirm false",
    ]);
  });
}

test("N-06 first named pipe instance rejects peers over 64 KiB", async () => {
  const { registerHooks } = await import("node:module");
  const stub = "data:text/javascript," + encodeURIComponent(`
    export const sent = [], modes = [], workerData = { pipeName: "test" };
    export const parentPort = { postMessage: v => sent.push(v), close() {} };
    export const wide = s => s, lastError = () => 0, readU32 = a => new DataView(a.buffer).getUint32(0, true);
    export const CloseHandle = () => {}, DisconnectNamedPipe = () => {}, ConnectNamedPipe = () => 1;
    export function CreateNamedPipeW(name, mode) { modes.push(mode); return modes.length === 1 ? 1n : 0n; }
    let bytes = new TextEncoder().encode(JSON.stringify({ args: ["a".repeat(65536)] }));
    export function ReadFile(h, buf, size, count) {
      const n = Math.min(size, bytes.length);
      buf.set(bytes.subarray(0, n));
      new DataView(count.buffer).setUint32(0, n, true);
      bytes = bytes.subarray(n);
      return n ? 1 : 0;
    }`);
  const hook = registerHooks({ resolve(s, c, next) {
    return ["lith:worker", "@typelith/bindgen-windows/win32", "../gen/windows.gen.js"].includes(s) ? { url: stub, shortCircuit: true } : next(s, c);
  } });
  try {
    await import("../src/host/windows-single-instance-thread.ts");
    const { sent, modes } = await import(stub);
    assert.deepEqual([modes[0] & 0x80000, sent.map(m => m.type)], [0x80000, ["ready"]]);
  } finally { hook.deregister(); }
});

test("Windows watchLocale reads locale lazily on first next(), never before", async () => {
  const { registerHooks } = await import("node:module");
  const stub = "data:text/javascript," + encodeURIComponent(`
    export let localeReads = 0;
    export const argv = [];
    export const unlinkSync = () => {}, writeFileSync = () => {}, existsSync = () => false;
    export const digest = () => new Uint8Array(0), toHex = () => "";
    export class Worker {}
    export const fromWide = () => "en-US", wide = s => s, lastError = () => 0;
    export const executableName = () => "app", readPointer = () => 0n, readU32 = () => 0, writePointer = () => {}, writeU32 = () => {};
    export const NativeBlock = {};
    export function GetUserDefaultLocaleName() { localeReads++; return 6; }
    export function GetLocaleInfoEx() { return 0; }
    export const ACTCTXW = {}, ActivateActCtx = () => 0, CloseHandle = () => {}, CoInitializeEx = () => 0, CoUninitialize = () => {};
    export const CreateActCtxW = () => 0n, CreateFileW = () => 0n, CreateMutexW = () => 0n, DeactivateActCtx = () => {};
    export const FlushFileBuffers = () => 0, GetTempPathW = () => 0;
    export const GetNamedPipeServerProcessId = () => 0, ILCreateFromPathW = () => 0n, ILFree = () => {};
    export const ReleaseActCtx = () => {}, ReleaseMutex = () => {}, SHOpenFolderAndSelectItems = () => 0, GetCurrentProcessId = () => 0, ProcessIdToSessionId = () => 1;
    export const WaitNamedPipeW = () => 0, WriteFile = () => 0, AllowSetForegroundWindow = () => 0;
    export const COINIT_APARTMENTTHREADED = 0, ERROR_ALREADY_EXISTS = 0, FILE_SHARE_READ = 0, FILE_SHARE_WRITE = 0;
    export const GENERIC_WRITE = 0, INVALID_HANDLE_VALUE = -1n, LOCALE_IMEASURE = 0, LOCALE_SSHORTTIME = 0, OPEN_EXISTING = 0;
  `);
  const mocked = new Set(["lith:crypto", "lith:process", "lith:fs", "lith:worker", "@typelith/bindgen-windows/win32", "../gen/windows.gen.js"]);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.includes("/app/src/host/windows-extra.ts") && mocked.has(specifier)) {
        return { url: stub, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    const mod = await import(new URL("../src/host/windows-extra.ts?test=r2-lazy-locale", import.meta.url).href);
    const s = await import(stub);
    const ac = new AbortController();
    const feed = mod.watchLocale({ signal: ac.signal });
    assert.equal(s.localeReads, 0, "watchLocale must not read locale before first next()");
    ac.abort();
    assert.deepEqual(await feed[Symbol.asyncIterator]().next(), { done: true, value: undefined });
    assert.equal(s.localeReads, 0, "aborted watchLocale must never read locale");

    const live = mod.watchLocale();
    assert.equal(s.localeReads, 0);
    const first = await live[Symbol.asyncIterator]().next();
    assert.equal(first.done, false);
    assert.equal(s.localeReads, 1);
    await live.close();
  } finally {
    hook.deregister();
  }
});
