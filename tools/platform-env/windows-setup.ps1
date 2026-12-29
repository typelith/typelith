# Windows VM developer tools for lith / Lapis. Idempotent; run elevated
# (the OpenSSH session of the VM's administrator account is elevated):
#   Get-Content windows-setup.ps1 | powershell -NoProfile -Command -
# Downloads land in C:\lith-tools\downloads; files already there are used as is.
# Installs only open-source tools that need no license click-through:
#   Git for Windows, Node 26.12.1 (zip), LLVM 23 (clang / clang-cl / lld-link / llvm-lib, tar.xz), rustup (no toolchain;
#   the repo's rust-toolchain.toml pins nightly-2026-09-11 on first use), Win32Metadata .winmd (NuGet, MIT).
# NOT installed (needs the user's license acceptance): Visual Studio Build Tools (MSVC CRT / link.exe) and the
# Windows SDK (um / ucrt import libraries and headers).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Root = 'C:\lith-tools'
$Dl = "$Root\downloads"
New-Item -ItemType Directory -Force -Path $Root, $Dl | Out-Null

function Get-File($url, $name) {
  $out = Join-Path $Dl $name
  if (-not (Test-Path $out)) { Write-Host "download $url"; Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile "$out.part"; Move-Item "$out.part" $out }
  return $out
}
function Add-MachinePath($dir) {
  $p = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if (($p -split ';') -notcontains $dir) { [Environment]::SetEnvironmentVariable('Path', "$p;$dir", 'Machine') }
}

# Git for Windows
if (-not (Test-Path 'C:\Program Files\Git\cmd\git.exe')) {
  $exe = Get-File 'https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/Git-2.56.1.2-64-bit.exe' 'Git-2.56.1.2-64-bit.exe'
  Start-Process -Wait -FilePath $exe -ArgumentList '/VERYSILENT', '/NORESTART', '/NOCANCEL', '/SP-', '/SUPPRESSMSGBOXES'
}

# Node 26.12.1
$NodeVer = '26.12.1'
if (-not (Test-Path "$Root\node\node.exe")) {
  $zip = Get-File "https://nodejs.org/dist/v$NodeVer/node-v$NodeVer-win-x64.zip" "node-v$NodeVer-win-x64.zip"
  Expand-Archive -Force $zip $Root
  Rename-Item "$Root\node-v$NodeVer-win-x64" 'node'
}
Add-MachinePath "$Root\node"

# LLVM 23 (the release line the repository is built with)
$LlvmVer = '23.1.5'
if (-not (Test-Path "$Root\llvm\bin\clang.exe")) {
  $name = "clang+llvm-$LlvmVer-x86_64-pc-windows-msvc"
  $tar = Get-File "https://github.com/llvm/llvm-project/releases/download/llvmorg-$LlvmVer/$name.tar.xz" "$name.tar.xz"
  & 'C:\Windows\System32\tar.exe' -xf $tar -C $Root
  Rename-Item "$Root\$name" 'llvm'
}
Add-MachinePath "$Root\llvm\bin"

# rustup (toolchain comes from rust-toolchain.toml)
if (-not (Test-Path "$env:USERPROFILE\.cargo\bin\rustup.exe")) {
  $ri = Get-File 'https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe' 'rustup-init.exe'
  & $ri -y --no-modify-path --default-host x86_64-pc-windows-msvc --default-toolchain none --profile minimal
}
Add-MachinePath "$env:USERPROFILE\.cargo\bin"
if (Test-Path "$Root\rustdist\dist\2026-09-11\channel-rust-nightly.toml") {
  $env:RUSTUP_DIST_SERVER = 'file:///C:/lith-tools/rustdist'
  & "$env:USERPROFILE\.cargo\bin\rustup.exe" toolchain install nightly-2026-09-11 --profile minimal
}

# Win32Metadata (Windows.Win32.winmd) for `lith bindgen winmd` Win32 / COM; WinRT metadata is the OS's own
# C:\Windows\System32\WinMetadata\*.winmd.
$MetaVer = '71.0.52-preview'
if (-not (Test-Path "$Root\winmd\Windows.Win32.winmd")) {
  $nupkg = Get-File "https://www.nuget.org/api/v2/package/Microsoft.Windows.SDK.Win32Metadata/$MetaVer" "win32metadata.$MetaVer.zip"
  Expand-Archive -Force $nupkg "$Root\win32metadata"
  New-Item -ItemType Directory -Force "$Root\winmd" | Out-Null
  Copy-Item "$Root\win32metadata\Windows.Win32.winmd" "$Root\winmd\"
}

$env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine')
& 'C:\Program Files\Git\cmd\git.exe' --version
& "$Root\node\node.exe" --version
& "$Root\llvm\bin\clang.exe" --version | Select-Object -First 1
& "$env:USERPROFILE\.cargo\bin\rustup.exe" --version
Get-Item "$Root\winmd\Windows.Win32.winmd" | Format-List Name, Length
