// @lapisui/passkeys on Windows: verifies real webauthn.dll WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable
// against independent PowerShell ground truth and typed option validation errors. Live MakeCredential / GetAssertion
// ceremonies are NOT-RUN in the VM without a FIDO2 / Windows Hello authenticator enrolled.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { consoleSession } from "../../bindgen-windows/test-support/session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const session = consoleSession();

const PS = String.raw`
Add-Type -Namespace LithWebAuthnTruth -Name Native -MemberDefinition '
  [DllImport("webauthn.dll")] public static extern uint WebAuthNGetApiVersionNumber();
  [DllImport("webauthn.dll")] public static extern int WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable(out int avail);
'
$ver = [LithWebAuthnTruth.Native]::WebAuthNGetApiVersionNumber()
$avail = 0
$hr = [LithWebAuthnTruth.Native]::WebAuthNIsUserVerifyingPlatformAuthenticatorAvailable([ref]$avail)
"truth-webauthn $ver $hr $($avail -ne 0)"
& $exe
`;

for (const mode of ["dev", "release"]) {
  test(`@lapisui/passkeys queries real webauthn.dll and enforces typed errors (${mode})`, { skip: session.skip }, async (t) => {
    const { exe, skip } = await session.buildProgram(PKG, resolve(PKG, "test/windows/passkeys-main.ts"), "passkeys", mode);
    if (skip) return t.skip(skip);
    const r = session.run(`$exe = '${exe}'\n` + PS, 120);
    assert.equal(r.status, 0, r.stdout);
    const lines = r.stdout.trim().split("\n").map(l => l.trimEnd());
    const truth = lines.find(l => l.startsWith("truth-webauthn "));
    assert.ok(truth, r.stdout);
    const [, ver, hr, expected] = truth.split(" ");
    assert.ok(Number(ver) >= 1, r.stdout);
    const expectedBool = Number(hr) >= 0 && expected === "True" ? "true" : "false";
    assert.ok(lines.includes("supported " + expectedBool), r.stdout);
    assert.ok(lines.includes("create-missing-rpid UNSUPPORTED_OPTION"), r.stdout);
    assert.ok(lines.includes("auth-missing-rpid UNSUPPORTED_OPTION"), r.stdout);
  });
}

test("every WebAuthn operation runs on a worker and settles with its reply, error or exit", async () => {
  const workers = [];
  const host = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "lith:worker": `
      export class Worker {
        constructor(url, { workerData }) { this.file = url.pathname.split("/").at(-1); this.data = workerData; this.on = (event, handler) => { this[event] = handler; }; state.push(this); }
      }`,
  }, workers);
  const start = (call) => { const result = call(); return { result, worker: workers.at(-1) }; };
  const supported = start(() => host.available());
  assert.deepEqual([supported.worker.file, supported.worker.data], ["windows-thread.ts", { kind: "available" }]);
  supported.worker.message({ value: true });
  assert.equal(await supported.result, true);
  const request = { rpId: "example.org" };
  const create = start(() => host.create(request));
  assert.deepEqual(create.worker.data, { kind: "create", request });
  create.worker.message({ value: null });
  assert.equal(await create.result, null);
  const refused = start(() => host.create(request));
  refused.worker.message({ error: "PERMISSION_DENIED", detail: "denied" });
  await assert.rejects(refused.result, { code: "PERMISSION_DENIED" });
  const login = start(() => host.authenticate(request));
  assert.deepEqual(login.worker.data, { kind: "authenticate", request });
  login.worker.exit();
  await assert.rejects(login.result, { code: "INTERNAL" }, "a worker that dies without a reply does not hang the caller");
  assert.equal(workers.length, 4);
});
