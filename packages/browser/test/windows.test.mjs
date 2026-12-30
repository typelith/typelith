// @lapisui/browser on Windows: test/windows/browser-main.ts built with
// `lith build` (dev and release) on Windows runs in the console session.
// The auth session listens on the real loopback and opens the system browser by ShellExecuteW (at an https address
// nothing answers on); PowerShell plays the provider by requesting the redirect URI with the right state, then with a
// wrong one first. Not on Windows or no console user: NOT-RUN with the reason, never a pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
$uri = Join-Path $dir 'redirect.txt'
$out = Join-Path $dir 'auth.out'
$p = Start-Process -FilePath $exe -ArgumentList 'auth', $uri -RedirectStandardOutput $out -PassThru -WindowStyle Hidden
$t0 = Get-Date
while (-not (Test-Path $uri) -and ((Get-Date) - $t0).TotalSeconds -lt 20) { Start-Sleep -Milliseconds 100 }
$r = Get-Content $uri -Raw
"truth-redirect " + ($r -match '^http://127\.0\.0\.1:\d+/callback$')
try { Invoke-WebRequest -UseBasicParsing "$($r)?state=wrong" | Out-Null; "truth-wrong-state accepted" } catch { "truth-wrong-state " + [int]$_.Exception.Response.StatusCode }
$ok = Invoke-WebRequest -UseBasicParsing "$($r)?code=abc&state=s-42"
"truth-callback " + $ok.StatusCode
$p.WaitForExit(20000) | Out-Null
Get-Content $out
& $exe cancel
& $exe refusals
`;

for (const mode of ["dev", "release"]) {
  test(`a lith program completes a loopback auth session through @lapisui/browser (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/browser-main.ts"), "browser", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS);
    assert.equal(r.status, 0, r.stdout);
    assert.deepEqual(r.stdout.trim().split("\n").map(l => l.trimEnd()), [
      "truth-redirect True",
      "truth-wrong-state 400",
      "truth-callback 200",
      `auth {"status":"success","url":"http://127.0.0.1:PORT/callback?code=abc&state=s-42"}`,
      `cancel {"status":"cancelled"}`,
      "refusal UNSUPPORTED_OS", // openInApp without the external fallback
      "refusal UNSUPPORTED_OPTION", // a fixed custom-scheme redirect
      "refusal UNSUPPORTED_OPTION", // ephemeral: "require"
      "refusal UNSUPPORTED_OPTION", // a non-https authorization URL
    ]);
  });
}
