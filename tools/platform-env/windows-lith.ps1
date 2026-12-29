# usage: windows-lith.ps1 <lith args...>   e.g.  windows-lith.ps1 build --release --project C:\lith-tools\hello\tsconfig.json -o C:\lith-tools\hello\hello.exe
$env:Path += ";C:\lith-tools\node;C:\lith-tools\llvm\bin"
$env:LITH_LLVM = "C:\lith-tools\llvm\bin"
if (-not $env:LITH_LIBLITH_A) { $env:LITH_LIBLITH_A = "$(Resolve-Path "$PSScriptRoot\..\..")\target\x86_64-pc-windows-msvc\lith\lith_prebuild.lib" }
cd (Resolve-Path "$PSScriptRoot\..\..")
& (node --no-warnings tools/lib/native-lith.mjs) @args 2>&1 | Out-Host
"lith rc=$LASTEXITCODE"
exit $LASTEXITCODE
