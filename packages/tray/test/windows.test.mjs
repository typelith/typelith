// @lapisui/tray on Windows: test/windows/tray-main.ts built with
// `lith build` (dev and release) on Windows runs in the console session.
// PowerShell finds the icon the shell recorded (NotifyIconSettings: this executable, the unique tooltip), promotes it to the
// taskbar, finds it through UI Automation by that tooltip, invokes it (the shell then sends the icon's callback
// messages), and checks that it is gone after close().
// Not on Windows or no console user: NOT-RUN with the reason, never a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes
$png = Join-Path $dir 'icon.png'
$bmp = New-Object Drawing.Bitmap 32, 32
$g = [Drawing.Graphics]::FromImage($bmp); $g.Clear([Drawing.Color]::FromArgb(255, 30, 144, 255)); $g.Dispose()
$bmp.Save($png, [Drawing.Imaging.ImageFormat]::Png)
$tip = 'lith-capw1-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
# Windows 11 24H2 names an icon whose tooltip has changed by its first tooltip and the present one; it does so with any program's icon.
function Find-Icon($name = $tip) {
  $root = [Windows.Automation.AutomationElement]::RootElement
  $named = foreach ($n in $name, "$tip $name") { New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, $n) }
  $cond = New-Object Windows.Automation.OrCondition($named)
  $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $cond)
}
$out = Join-Path $dir 'tray.out'
$p = Start-Process -FilePath $exe -ArgumentList $png, $tip, '20000', '--menu' -RedirectStandardOutput $out -PassThru -WindowStyle Hidden
$t0 = Get-Date
while (-not ((Test-Path $out) -and (Get-Content $out -Raw) -match 'added|error') -and ((Get-Date) - $t0).TotalSeconds -lt 20) { Start-Sleep -Milliseconds 100 }
# Explorer records every icon it accepted under NotifyIconSettings (executable, first tooltip). New icons start in the
# overflow, outside the UI Automation tree: promoting this one (IsPromoted, the user's "show in taskbar") puts it there.
$entry = $null; $t0 = Get-Date
while ($entry -eq $null -and ((Get-Date) - $t0).TotalSeconds -lt 10) {
  $entry = Get-ChildItem 'HKCU:\Control Panel\NotifyIconSettings' | ? { (Get-ItemProperty $_.PSPath).InitialTooltip -eq $tip } | Select -First 1
  if ($entry -eq $null) { Start-Sleep -Milliseconds 300 }
}
"truth-registered " + ($entry -ne $null) + " " + ($entry -ne $null -and (Get-ItemProperty $entry.PSPath).ExecutablePath -eq $exe)
if ($entry -ne $null) { Set-ItemProperty $entry.PSPath -Name IsPromoted -Value 1 -Type DWord }
$icon = $null; $t0 = Get-Date
while ($icon -eq $null -and ((Get-Date) - $t0).TotalSeconds -lt 10) { $icon = Find-Icon; if ($icon -eq $null) { Start-Sleep -Milliseconds 300 } }
"truth-present " + ($icon -ne $null)
if ($icon -ne $null) {
  $r = $icon.Current.BoundingRectangle
  "truth-rect " + [int]$r.Width + "x" + [int]$r.Height
  # Verify TaskbarCreated re-add: broadcast RegisterWindowMessageW("TaskbarCreated") to all top-level windows.
  Add-Type -Namespace LithTrayTest -Name Native -MemberDefinition '[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern uint RegisterWindowMessageW(string name); [DllImport("user32.dll")] public static extern bool SendNotifyMessageW(IntPtr hwnd, uint msg, UIntPtr wp, IntPtr lp);'
  $tc = [LithTrayTest.Native]::RegisterWindowMessageW('TaskbarCreated')
  [void][LithTrayTest.Native]::SendNotifyMessageW([IntPtr]0xFFFF, $tc, [UIntPtr]::Zero, [IntPtr]::Zero)
  Start-Sleep -Milliseconds 400
  $icon2 = $null; $t0 = Get-Date
  while ($icon2 -eq $null -and ((Get-Date) - $t0).TotalSeconds -lt 8) { $icon2 = Find-Icon; if ($icon2 -eq $null) { Start-Sleep -Milliseconds 250 } }
  "truth-readded " + ($icon2 -ne $null)
  $target = if ($icon2 -ne $null) { $icon2 } else { $icon }
  $inv = $null
  if ($target.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) { $inv.Invoke(); "truth-invoked True" } else { "truth-invoked False" }
  # menuOnLeftClick opened the native TrackPopupMenuEx popup menu; find and invoke PickMeItem through UI Automation.
  $root = [Windows.Automation.AutomationElement]::RootElement
  $mcond = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, 'PickMeItem')
  $item = $null; $t0 = Get-Date
  while ($item -eq $null -and ((Get-Date) - $t0).TotalSeconds -lt 8) {
    $item = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $mcond)
    if ($item -eq $null) { Start-Sleep -Milliseconds 150 }
  }
  "truth-menu-found " + ($item -ne $null)
  if ($item -ne $null) {
    $minv = $null
    if ($item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$minv)) { $minv.Invoke(); "truth-menu-invoked True" } else { "truth-menu-invoked False" }
  }
}
# update(): the same icon under the new tooltip, with the new menu
$icon3 = $null; $t0 = Get-Date
while ($icon3 -eq $null -and ((Get-Date) - $t0).TotalSeconds -lt 10) { $icon3 = Find-Icon ($tip + '-2'); if ($icon3 -eq $null) { Start-Sleep -Milliseconds 250 } }
"truth-updated " + ($icon3 -ne $null) + " " + ((Find-Icon) -eq $null)
if ($icon3 -ne $null) {
  $inv = $null
  if ($icon3.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$inv)) { $inv.Invoke() }
  $cond = New-Object Windows.Automation.PropertyCondition([Windows.Automation.AutomationElement]::NameProperty, 'SecondItem')
  $item = $null; $t0 = Get-Date
  while ($item -eq $null -and ((Get-Date) - $t0).TotalSeconds -lt 8) {
    $item = [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Descendants, $cond)
    if ($item -eq $null) { Start-Sleep -Milliseconds 150 }
  }
  $minv = $null
  if ($item -ne $null -and $item.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$minv)) { $minv.Invoke() }
}
$p.WaitForExit(40000) | Out-Null
Get-Content $out
Start-Sleep -Milliseconds 500
"truth-gone " + ((Find-Icon) -eq $null -and (Find-Icon ($tip + '-2')) -eq $null)
if ($entry -ne $null) { Remove-Item -Recurse -Force $entry.PSPath }
& $exe $png --title
`;

for (const mode of ["dev", "release"]) {
  test(`a lith program puts a real notification-area icon up through @lapisui/tray (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/tray-main.ts"), "tray", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 180);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    assert.equal(lines[0], "truth-registered True True", r.stdout); // the shell took the icon of this executable
    assert.equal(lines[1], "truth-present True", r.stdout);
    assert.match(r.stdout, /^truth-rect \d+x\d+$/m);
    assert.ok(lines.includes("truth-readded True"), r.stdout);
    assert.ok(lines.includes("truth-menu-found True"), r.stdout);
    assert.ok(lines.includes("truth-menu-invoked True"), r.stdout);
    assert.ok(lines.includes("added"), r.stdout);
    const events = lines.filter(l => l.startsWith("event ")).map(l => JSON.parse(l.slice(6)));
    const click = events.find(e => e.type === "click");
    assert.ok(click, "the invoked icon produced a click event:\n" + r.stdout);
    assert.equal(click.button, "left");
    assert.ok(click.bounds === null || (click.bounds.width > 0 && click.bounds.height > 0), JSON.stringify(click));
    assert.deepEqual(events.filter(e => e.type === "menu-item").map(e => e.id), ["pick-me", "second"], "the first menu's item, then the updated menu's:\n" + r.stdout);
    assert.ok(lines.includes("truth-updated True True"), "the icon changed its tooltip in place:\n" + r.stdout);
    assert.ok(lines.includes("update title UNSUPPORTED_OPTION"), r.stdout);
    assert.ok(lines.includes("removed"), r.stdout);
    assert.ok(lines.includes("truth-gone True"), r.stdout);
    assert.equal(lines.at(-1), "error UNSUPPORTED_OPTION", "a title option is refused");
  });
}
