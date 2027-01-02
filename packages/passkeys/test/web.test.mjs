import assert from "node:assert/strict";
import test from "node:test";
import * as fallback from "@lapisui/passkeys";
import { available, create, authenticate } from "../src/host/web.ts";

test("unsupported host and browser without WebAuthn", async () => {
  for (const fn of [fallback.available, fallback.create, fallback.authenticate,
    create, authenticate]) await assert.rejects(fn(), { code: "UNSUPPORTED_OS" });
  assert.equal(await available(), false);
});

test("WebAuthn preserves sliced IDs and converts registration and assertion bytes", async t => {
  const bytes = n => Uint8Array.of(n).buffer;
  const challenge = Uint8Array.of(8, 3, 9).subarray(1, 2);
  const descriptor = { id: challenge, type: "public-key" };
  globalThis.PublicKeyCredential = class {
    type = "public-key";
    id = "AQ";
    rawId = bytes(1);
    constructor(response) { this.response = { clientDataJSON: bytes(2), ...response }; }
  };
  t.after(() => { delete globalThis.PublicKeyCredential; delete navigator.credentials; });
  navigator.credentials = {
    async create({ publicKey }) {
      assert.deepEqual(publicKey.challenge, Uint8Array.of(3));
      assert.equal(publicKey.user.id.buffer.byteLength, 1);
      assert.deepEqual(publicKey.excludeCredentials, [descriptor]);
      return new PublicKeyCredential({ attestationObject: bytes(4), getTransports: () => ["internal"] });
    },
    async get({ publicKey }) {
      assert.deepEqual(publicKey.allowCredentials, [descriptor]);
      return new PublicKeyCredential({ signature: bytes(5), authenticatorData: bytes(6), userHandle: null });
    },
  };
  assert.equal(await available(), true);
  const reg = await create({ challenge, user: { id: challenge, name: "a", displayName: "A" },
    rp: { name: "example" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [descriptor] });
  assert.deepEqual(reg.rawId, Uint8Array.of(1));
  assert.deepEqual(reg.response, { clientDataJSON: Uint8Array.of(2), attestationObject: Uint8Array.of(4), transports: ["internal"] });
  const auth = await authenticate({ challenge, allowCredentials: [descriptor] });
  assert.deepEqual(auth.response, { signature: Uint8Array.of(5), authenticatorData: Uint8Array.of(6),
    clientDataJSON: Uint8Array.of(2), userHandle: null });
  navigator.credentials.get = async () => { throw new DOMException("", "NotAllowedError"); };
  await assert.rejects(authenticate({ challenge }), { code: "PERMISSION_DENIED" });
  navigator.credentials.get = async () => { throw new DOMException("", "AbortError"); };
  assert.equal(await authenticate({ challenge }), null);
  navigator.credentials.create = async () => null;
  assert.equal(await create({ challenge, user: { id: challenge, name: "a", displayName: "A" },
    rp: { name: "example" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }] }), null);
});

test("registering a credential the authenticator already holds is the system's refusal", async t => {
  globalThis.PublicKeyCredential = class {};
  t.after(() => { delete globalThis.PublicKeyCredential; delete navigator.credentials; });
  navigator.credentials = { get: async () => null, create: async () => { throw new DOMException("", "InvalidStateError"); } };
  const id = new Uint8Array(1);
  await assert.rejects(create({ challenge: id, user: { id, name: "a", displayName: "A" }, rp: { name: "r" }, pubKeyCredParams: [] }), { code: "SYSTEM_POLICY" });
});
