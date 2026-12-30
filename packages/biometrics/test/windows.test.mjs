// @lapisui/biometrics on Windows: queries WinRT UserConsentVerifier.CheckAvailabilityAsync and compares
// against independent PowerShell ground truth. Interactive Hello prompt is NOT-RUN when no Hello device is enrolled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[void][Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType=WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`1" + `' })[0]
$op = [Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()
$task = $asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null, @($op))
$task.Wait() | Out-Null
"truth-hello " + $task.Result.ToString()
& $exe
`;

const MAP = {
  Available: "available",
  NotConfiguredForUser: "not-enrolled",
  DeviceNotPresent: "unavailable",
  DisabledByPolicy: "unavailable",
  DeviceBusy: "unavailable",
};

for (const mode of ["dev", "release"]) {
  test(`@lapisui/biometrics matches Windows Hello UserConsentVerifier ground truth (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/biometrics-main.ts"), "biometrics", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const truth = lines.find(l => l.startsWith("truth-hello "))?.slice(12);
    assert.ok(truth && truth in MAP, r.stdout);
    assert.ok(lines.includes("status " + MAP[truth]), r.stdout);
    assert.ok(lines.includes("companion-err UNSUPPORTED_OPTION"), r.stdout);
    if (MAP[truth] !== "available") {
      assert.ok(lines.includes("auth-unavail HARDWARE_UNAVAILABLE") || lines.includes("auth-unavail SYSTEM_POLICY"), r.stdout);
    }
  });
}
