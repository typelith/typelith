# Runs `cargo <args>` in this checkout with the vendored crates (windows-build.ps1 sets the source replacement up) and the MSVC
# toolchain; the output goes to C:\lith-tools\cargo.log as well. Usage: windows-cargo.ps1 test -p lith-core --lib
$ErrorActionPreference = "Continue"
$env:Path += ";$env:USERPROFILE\.cargo\bin;C:\lith-tools\node;C:\lith-tools\llvm\bin"
$env:CARGO_BUILD_JOBS = "4"
cd (Resolve-Path "$PSScriptRoot\..\..")
$line = "cargo " + ($args -join " ") + " > C:\lith-tools\cargo.log 2>&1"
cmd /c $line
$rc = $LASTEXITCODE
"cargo rc=$rc"
Get-Content C:\lith-tools\cargo.log -Tail 40
exit $rc
