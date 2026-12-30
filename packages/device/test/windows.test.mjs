// @lapisui/device (power + network) on Windows: builds test/windows/device-main.ts in both dev and release
// modes and compares against independent PowerShell ground truth (Win32 GetSystemPowerStatus, WinRT NetworkInformation,
// and elevated `powercfg /requests` while keepAwake() is held and after release).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const INTERACTIVE = resolve(PKG, "../../tools/platform-env/winvm-interactive.ps1");
const session = consoleSession();

const PS = String.raw`
Add-Type -Namespace LithDevTruth -Name Native -MemberDefinition '
  [StructLayout(LayoutKind.Sequential)]
  public struct SYSTEM_POWER_STATUS {
    public byte ACLineStatus;
    public byte BatteryFlag;
    public byte BatteryLifePercent;
    public byte SystemStatusFlag;
    public uint BatteryLifeTime;
    public uint BatteryFullLifeTime;
  }
  [DllImport("kernel32.dll")] public static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS s);
'
$sps = New-Object LithDevTruth.Native+SYSTEM_POWER_STATUS
[void][LithDevTruth.Native]::GetSystemPowerStatus([ref]$sps)
"truth-power $($sps.ACLineStatus) $($sps.BatteryFlag) $($sps.BatteryLifePercent)"

[void][Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType=WindowsRuntime]
$prof = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
if ($prof -eq $null) {
  "truth-network None None"
} else {
  $lvl = $prof.GetNetworkConnectivityLevel().ToString()
  $cost = $prof.GetConnectionCost()
  $ct = if ($cost -ne $null) { $cost.NetworkCostType.ToString() } else { "Unknown" }
  $roam = if ($cost -ne $null) { $cost.Roaming } else { $false }
  $over = if ($cost -ne $null) { $cost.OverDataLimit } else { $false }
  "truth-network $lvl $ct $roam $over"
}

& $exe status
`;

function expectedPower(ac, flag, pct) {
  const noBat = flag === 128;
  return {
    batteryLevel: !noBat && pct <= 100 ? pct / 100 : null,
    charging: noBat ? null : (flag !== 255 && (flag & 8) !== 0) ? true : ac === 1 ? true : ac === 0 ? false : null,
    thermal: "unknown",
  };
}

function expectedNetwork(lvl, ct, roam, over) {
  const internet = { None: "none", LocalAccess: "limited", ConstrainedInternetAccess: "captive", InternetAccess: "validated" }[lvl] ?? "none";
  if (lvl === "None") return { internet: "none", metered: null };
  let metered = ct === "Fixed" || ct === "Variable" ? true : ct === "Unrestricted" ? false : null;
  if (roam === "True" || over === "True") metered = true;
  return { internet, metered };
}

async function verifyKeepAwake(exe) {
  // Run keepAwake() inside the interactive console session while inspecting the kernel power request table
  // from this elevated runner with `powercfg /requests`.
  const dir = mkdtempSync(join(tmpdir(), "lith-wake-"));
  const outFile = join(dir, "wake.out");
  const script = join(dir, "wake.ps1");
  writeFileSync(script, `[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$p = Start-Process -FilePath '${exe}' -ArgumentList 'wake', '4000' -RedirectStandardOutput '${outFile}' -PassThru -WindowStyle Hidden\n$p.WaitForExit(30000) | Out-Null\nexit $p.ExitCode\n`);
  const task = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
    `& '${INTERACTIVE}' -Script '${script}' -TimeoutSec 60; exit $LASTEXITCODE`], { stdio: ["ignore", "pipe", "pipe"] });
  let taskOut = "";
  task.stdout.on("data", c => { taskOut += c.toString("utf8"); });
  task.stderr.on("data", c => { taskOut += c.toString("utf8"); });
  try {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (existsSync(outFile) && readFileSync(outFile, "utf8").includes("awake")) break;
      await new Promise(r => setTimeout(r, 150));
    }
    assert.ok(existsSync(outFile) && readFileSync(outFile, "utf8").includes("awake"), `wake did not start:\n${taskOut}`);
    const during = spawnSync("powercfg.exe", ["/requests"], { encoding: "utf8" });
    const rc = await new Promise(res => task.on("exit", res));
    const afterReq = spawnSync("powercfg.exe", ["/requests"], { encoding: "utf8" });
    const progOut = readFileSync(outFile, "utf8");
    assert.equal(rc, 0, `${taskOut}\n${progOut}`);
    assert.match(progOut, /released closed/, progOut);
    const exeName = basename(exe);
    assert.equal(during.status, 0, during.stderr || during.stdout);
    assert.ok(during.stdout.includes(exeName), `powercfg /requests during keepAwake should list ${exeName}:\n${during.stdout}`);
    assert.ok(!afterReq.stdout.includes(exeName), `powercfg /requests after close should not list ${exeName}:\n${afterReq.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const mode of ["dev", "release"]) {
  test(`@lapisui/device power & network match Windows ground truth (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/device-main.ts"), "device", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const tp = lines.find(l => l.startsWith("truth-power ")).split(" ").slice(1).map(Number);
    const tn = lines.find(l => l.startsWith("truth-network ")).split(" ").slice(1);
    const expP = expectedPower(tp[0], tp[1], tp[2]);
    const expN = expectedNetwork(tn[0], tn[1], tn[2], tn[3]);
    assert.deepEqual(JSON.parse(lines.find(l => l.startsWith("power ")).slice(6)), expP, r.stdout);
    assert.deepEqual(JSON.parse(lines.find(l => l.startsWith("watch-power ")).slice(12)), expP, r.stdout);
    assert.deepEqual(JSON.parse(lines.find(l => l.startsWith("network ")).slice(8)), expN, r.stdout);
    assert.deepEqual(JSON.parse(lines.find(l => l.startsWith("watch-network ")).slice(14)), expN, r.stdout);
    await verifyKeepAwake(exe);
  });
}
