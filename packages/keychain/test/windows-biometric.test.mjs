// @lapisui/keychain/biometric on Windows: verifies Windows Hello gate (KeyCredentialManager +
// UserConsentVerifier) against PowerShell ground truth. Live biometric enroll/unlock is NOT-RUN in the VM
// without a Windows Hello hardware device / PIN enrolled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.KeyCredentialManager, Windows.Security.Credentials, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`1" + `' })[0]
$op = [Windows.Security.Credentials.KeyCredentialManager]::IsSupportedAsync()
$task = $asTask.MakeGenericMethod([bool]).Invoke($null, @($op))
$task.Wait() | Out-Null
"truth-kcm " + $task.Result
& $exe
`;

for (const mode of ["dev", "release"]) {
  test(`@lapisui/keychain/biometric gates on Windows Hello and reports typed errors (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/biometric-main.ts"), "keychain-bio", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    assert.ok(lines.includes("deny PERMISSION_DENIED"), r.stdout);
    const kcm = lines.find(l => l.startsWith("truth-kcm "))?.slice(10);
    assert.ok(kcm === "True" || kcm === "False", r.stdout);
    if (kcm === "False") {
      assert.ok(lines.includes("set-err HARDWARE_UNAVAILABLE") || lines.includes("set-err SYSTEM_POLICY"), r.stdout);
    }
  });
}
