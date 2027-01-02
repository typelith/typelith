// @lapisui/passkeys on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  decodeAuthenticationResponse, decodeRegistrationResponse, encodeCreationOptions, encodeRequestOptions, fromBase64Url, mapCredentialException, toBase64Url,
} from "../src/host/android-map.ts";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("WebAuthn Level 3 base64url and JSON encoding/decoding", () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 255]);
  assert.deepEqual(fromBase64Url(toBase64Url(bytes)), bytes);
  const creation = JSON.parse(encodeCreationOptions({
    challenge: new Uint8Array([1, 2, 3]),
    rp: { id: "lith.dev", name: "Lith" },
    user: { id: new Uint8Array([4, 5]), name: "ada", displayName: "Ada" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  }));
  assert.equal(creation.challenge, toBase64Url(new Uint8Array([1, 2, 3])));
  assert.equal(creation.user.id, toBase64Url(new Uint8Array([4, 5])));

  const req = JSON.parse(encodeRequestOptions({ challenge: new Uint8Array([7, 8]), rpId: "lith.dev" }));
  assert.equal(req.rpId, "lith.dev");

  const reg = decodeRegistrationResponse(JSON.stringify({
    id: toBase64Url(new Uint8Array([10, 11])),
    authenticatorAttachment: "platform",
    response: {
      clientDataJSON: toBase64Url(new Uint8Array([12, 13])),
      attestationObject: toBase64Url(new Uint8Array([14, 15])),
      transports: ["internal"],
    },
  }));
  assert.deepEqual(reg.rawId, new Uint8Array([10, 11]));
  assert.deepEqual(reg.response.clientDataJSON, new Uint8Array([12, 13]));
  assert.deepEqual(reg.response.attestationObject, new Uint8Array([14, 15]));
  assert.deepEqual(reg.response.transports, ["internal"]);

  const auth = decodeAuthenticationResponse(JSON.stringify({
    id: toBase64Url(new Uint8Array([20, 21])),
    response: {
      clientDataJSON: toBase64Url(new Uint8Array([22])),
      authenticatorData: toBase64Url(new Uint8Array([23])),
      signature: toBase64Url(new Uint8Array([24])),
      userHandle: toBase64Url(new Uint8Array([25])),
    },
  }));
  assert.deepEqual(auth.response.signature, new Uint8Array([24]));
  assert.deepEqual(auth.response.userHandle, new Uint8Array([25]));
});

test("fromBase64Url rejects len % 4 === 1 and malformed padding while keeping valid unpadded Base64URL", () => {
  // Valid unpadded Base64URL (lengths 0, 2, 3, 4, 6, 7, 8)
  assert.deepEqual(fromBase64Url(""), new Uint8Array([]));
  assert.deepEqual(fromBase64Url("QQ"), new Uint8Array([0x41])); // len % 4 === 2
  assert.deepEqual(fromBase64Url("QUI"), new Uint8Array([0x41, 0x42])); // len % 4 === 3
  assert.deepEqual(fromBase64Url("QUJD"), new Uint8Array([0x41, 0x42, 0x43])); // len % 4 === 0
  // Valid padded Base64URL
  assert.deepEqual(fromBase64Url("QQ=="), new Uint8Array([0x41]));
  assert.deepEqual(fromBase64Url("QUI="), new Uint8Array([0x41, 0x42]));
  // Invalid len % 4 === 1 must throw CORRUPT
  for (const bad of ["A", "AAAAA", "A===", "AA===", "QQ="]) {
    assert.throws(() => fromBase64Url(bad), { code: "CORRUPT" }, `expected CORRUPT for "${bad}"`);
  }
});

test("mapCredentialException maps CredentialManager exception types", () => {
  assert.equal(mapCredentialException(null), "INTERNAL");
  assert.equal(mapCredentialException("android.credentials.CreateCredentialException.TYPE_USER_CANCELED"), "USER_CANCELLED");
  assert.equal(mapCredentialException("androidx.credentials.TYPE_CREATE_CREDENTIAL_UNSUPPORTED_EXCEPTION"), "UNSUPPORTED_OS");
  assert.equal(mapCredentialException("android.credentials.GetCredentialException.TYPE_NO_CREDENTIAL"), "HARDWARE_UNAVAILABLE");
  assert.equal(mapCredentialException("android.credentials.CreateCredentialException.TYPE_NO_CREATE_OPTIONS"), "HARDWARE_UNAVAILABLE");
  assert.equal(mapCredentialException("android.credentials.CreateCredentialException.TYPE_UNKNOWN"), "INTERNAL");
});

test("passkeys host checks API level, provider availability, foreground Activity, and returns null on cancel", async t => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=probe", import.meta.url), `
    const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
    export const state = { sdk: 33, hasCm: true, empty: false, act: null };
    export const Build_VERSION = { get SDK_INT() { return state.sdk; } };
    export const application = () => ({});
    export const activity = () => state.act;
    export const systemService = () => state.hasCm ? dispose({ as: () => dispose() }) : null;
    export class Context {
      getPackageManager() { return dispose({ queryIntentServices: () => dispose({ isEmpty: () => state.empty }) }); }
      getMainExecutor() { return dispose(); }
    }
    export class Activity {
      constructor(a) { this._a = a; }
      isFinishing() { return this._a.finishing; }
      isDestroyed() { return this._a.destroyed; }
      as() { return dispose(); }
      close() {}
      [Symbol.dispose]() {}
    }
    export const Intent = { create: () => dispose() };
    export const Bundle = { create: () => dispose({ putString() {}, getString: () => null }) };
  `);
  const createReq = {
    challenge: new Uint8Array([1, 2]),
    rp: { id: "lith.dev", name: "Lith" },
    user: { id: new Uint8Array([3]), name: "a", displayName: "A" },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
  };
  assert.equal(await host.available(), false);
  await assert.rejects(host.create(createReq), { code: "UNSUPPORTED_OS" });

  fixture.state.sdk = 34;
  fixture.state.empty = true;
  assert.equal(await host.available(), false);
  await assert.rejects(host.create(createReq), { code: "HARDWARE_UNAVAILABLE" });

  fixture.state.empty = false;
  assert.equal(await host.available(), true);
  await assert.rejects(host.create(createReq), { code: "INTERNAL", message: /no foreground Activity/ });
  fixture.state.act = { finishing: true, destroyed: false };
  await assert.rejects(host.authenticate({ challenge: new Uint8Array([1]) }), { code: "INTERNAL", message: /no foreground Activity/ });

  fixture.state.act = { finishing: false, destroyed: false };
  const disposable = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
  t.after(() => { delete globalThis.__lithJniShim; });
  globalThis.__lithJniShim = {
    constructorMethod: () => () => disposable(),
    method: (cls, name) => {
      if (cls === "android.credentials.CredentialManager" && (name === "createCredential" || name === "getCredential")) {
        return (_cm, _ctx, _req, _sig, _exec, receiver) => {
          const errType = name === "createCredential"
            ? "android.credentials.CreateCredentialException.TYPE_USER_CANCELED"
            : "android.credentials.GetCredentialException.TYPE_USER_CANCELED";
          receiver.methods.onError.call(disposable({ as: () => disposable({ errType }), errType }));
        };
      }
      if (name === "getType") return err => err.errType;
      if (name === "getMessage") return () => "cancelled";
      return () => disposable();
    },
  };
  assert.equal(await host.create(createReq), null);
  assert.equal(await host.authenticate({ challenge: new Uint8Array([1]) }), null);
});
