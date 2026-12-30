// @lapisui/keychain on Windows: test/windows/keychain-main.ts built with
// `lith build` (dev and release) on Windows runs in the console session against
// the real Credential Manager; PowerShell checks each step independently (cmdkey, and advapi32 CredRead from C#).
// Not on Windows or no console user: NOT-RUN with the reason, never a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

// The C# side reads the same credential with CredReadW and decodes its blob as UTF-16 (what cmdkey stores too).
const PS = String.raw`
$svc = 'lith-capw1-' + [guid]::NewGuid().ToString('N').Substring(0, 8)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Cred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct C { public int Flags; public int Type; public string Target; public string Comment;
    public long Written; public int BlobSize; public IntPtr Blob; public int Persist; public int AttrCount; public IntPtr Attrs; public string Alias; public string User; }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CredReadW(string t, int type, int f, out IntPtr c);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static string Read(string target) {
    IntPtr p; if (!CredReadW(target, 1, 0, out p)) return "<none " + Marshal.GetLastWin32Error() + ">";
    try { var c = (C)Marshal.PtrToStructure(p, typeof(C)); return c.User + "|" + c.Persist + "|" + Marshal.PtrToStringUni(c.Blob, c.BlobSize / 2); } finally { CredFree(p); }
  }
}
'@
$value = 'p' + [char]0xE4 + 'ss w' + [char]0x2713 + 'rd'
$vf = Join-Path $dir 'value.txt'
[IO.File]::WriteAllText($vf, $value, (New-Object Text.UTF8Encoding $false))
& $exe set $svc alice "@$vf"
"truth-set " + [Cred]::Read("$svc/alice")
"truth-cmdkey " + [bool]((cmdkey /list:"$svc/alice" | Out-String) -match [regex]::Escape("$svc/alice"))
& $exe get $svc alice
cmdkey /generic:"$svc/bob" /user:bob /pass:fromcmdkey | Out-Null
& $exe get $svc bob
cmdkey /generic:"$svc/carol" /user:mallory /pass:other | Out-Null
& $exe get $svc carol
& $exe bytes $svc dave
& $exe big $svc erin
& $exe delete $svc alice
"truth-deleted " + [Cred]::Read("$svc/alice").StartsWith('<none 1168>')
& $exe get $svc nobody
foreach ($a in 'bob', 'carol', 'dave') { cmdkey /delete:"$svc/$a" | Out-Null }
"value " + $value
`;

for (const mode of ["dev", "release"]) {
  test(`CNG keeps a per-program non-exportable signing key (${mode})`,
    { skip: session.skip && session.skip.replace("NOT-RUN:", "NOT RUN:") }, async t => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/signing-main.ts"), "lapis-signing", mode);
    if (skip) return t.skip(skip.replace("NOT-RUN:", "NOT RUN:"));
    const r = session.run(`$exe = '${exe}'\n` + String.raw`
$id = [guid]::NewGuid().ToString('N')
$name = 'lapis-signing:lapis.signing:' + [BitConverter]::ToString([Text.Encoding]::UTF8.GetBytes($id)).Replace('-', '').ToLowerInvariant()
try {
  & $exe create $id
  & $exe get $id
  foreach ($provider in 'Microsoft Platform Crypto Provider', 'Microsoft Software Key Storage Provider') {
    $ksp = New-Object System.Security.Cryptography.CngProvider($provider)
    if ([Security.Cryptography.CngKey]::Exists($name, $ksp)) {
      $key = [Security.Cryptography.CngKey]::Open($name, $ksp)
      try {
        $kind = if ($provider -match 'Platform') { 'hardware' } else { 'system' }
        $point = $key.Export([Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
        $kind + ' 04' + [BitConverter]::ToString($point, 8).Replace('-', '').ToLowerInvariant()
        'policy ' + [int]$key.ExportPolicy + ' machine ' + $key.IsMachineKey
      } finally { $key.Dispose() }
    }
  }
} finally { & $exe delete $id }
`);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(s => s.trim());
    assert.match(lines[0], /^(hardware|system) 04[0-9a-f]{128}$/);
    assert.deepEqual(lines, [lines[0], lines[0], lines[0], "policy 0 machine False", "KEY_INVALIDATED"]);
  });

  test(`a lith program uses the real Windows Credential Manager through @lapisui/keychain (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/keychain-main.ts"), "keychain", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const value = lines.find(l => l.startsWith("value "))?.slice(6);
    assert.deepEqual(lines, [
      "set ok",
      `truth-set alice|2|${value}`, // UserName, CRED_PERSIST_LOCAL_MACHINE, the UTF-16 password
      "truth-cmdkey True",
      `get ${JSON.stringify(value)}`,
      `get "fromcmdkey"`, // a credential cmdkey wrote reads back as its password
      "get null", // same TargetName, another UserName: not this account's item
      "bytes [0,1,2,250,255]",
      "error TOO_LARGE",
      "delete ok null", // the second delete of a missing item resolves too
      "truth-deleted True",
      "get null",
      `value ${value}`,
    ]);
  });
}
