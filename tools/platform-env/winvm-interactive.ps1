# Runs a PowerShell script file in the VM's interactive console session (the logged-on user's desktop) and prints its output.
# WinRT Clipboard, window stations and similar need a desktop; an OpenSSH session has none (session 0 / no window station).
# Usage (from an SSH shell):  powershell -File tools\platform-env\winvm-interactive.ps1 <script.ps1> [timeoutSec]
param([Parameter(Mandatory)][string]$Script, [int]$TimeoutSec = 600)
$ErrorActionPreference = 'Stop'
$dir = 'C:\lith-tools\run'
New-Item -ItemType Directory -Force $dir | Out-Null
$id = [guid]::NewGuid().ToString('N').Substring(0, 8)
$out = "$dir\$id.out"; $done = "$dir\$id.done"
$wrapper = "$dir\$id.ps1"
@"
`$ErrorActionPreference = 'Continue'
try { & '$((Resolve-Path $Script).Path)' *>&1 | Out-File -Encoding utf8 '$out' } catch { `$_ | Out-File -Append -Encoding utf8 '$out' }
`$LASTEXITCODE | Out-File '$done'
"@ | Set-Content -Encoding utf8 $wrapper
$user = (Get-CimInstance Win32_ComputerSystem).UserName
if (-not $user) { throw 'no interactive user is logged on to the console' }
$a = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $wrapper"
$p = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName "lith-int-$id" -Action $a -Principal $p -Force | Out-Null
Start-ScheduledTask -TaskName "lith-int-$id"
$t0 = Get-Date
while (-not (Test-Path $done) -and ((Get-Date) - $t0).TotalSeconds -lt $TimeoutSec) { Start-Sleep -Milliseconds 500 }
if (Test-Path $out) { Get-Content $out }
Unregister-ScheduledTask -TaskName "lith-int-$id" -Confirm:$false
if (-not (Test-Path $done)) { Write-Error 'timed out'; exit 124 }
exit ([int](Get-Content $done))
