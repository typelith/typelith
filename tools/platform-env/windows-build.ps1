# Builds liblith.a for x86_64-pc-windows-msvc in this checkout: a cargo build in which
# vendored sources take the place of crates.io (`cargo vendor --locked <dir>` on another machine, unpacked to C:\lith-tools\vendor: for a machine with a slow network).
# Output: target\x86_64-pc-windows-msvc\lith\lith_prebuild.lib (LITH_LIBLITH_A for `lith build` in checkout mode); log in C:\lith-tools\wbuild.log.
#   windows-build.ps1 [-Pkg lith-prebuild] [-Vendor C:/lith-tools/vendor]
param([string]$Pkg = 'lith-prebuild', [string]$Vendor = 'C:/lith-tools/vendor')
$ErrorActionPreference = 'Continue'
$env:Path += ";$env:USERPROFILE\.cargo\bin;C:\lith-tools\node;C:\lith-tools\llvm\bin"
@"
[source.crates-io]
replace-with = "vendored-sources"
[source.vendored-sources]
directory = "$Vendor"
"@ | Set-Content "$env:USERPROFILE\.cargo\config.toml"
cd (Resolve-Path "$PSScriptRoot\..\..")
$env:CARGO_BUILD_JOBS = 4
node tools/build/quickjs.mjs
if ($LASTEXITCODE -ne 0) { exit 1 }
$t = Measure-Command {
  cargo build -p $Pkg --profile lith --target x86_64-pc-windows-msvc --keep-going --config crates/lith-prebuild/liblith.toml 2>&1 | Tee-Object C:\lith-tools\wbuild.log | select -last 40
}
"seconds: $($t.TotalSeconds)"
exit $LASTEXITCODE
