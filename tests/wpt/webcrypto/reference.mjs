// Only for the Node reference process. The shared Node shim predates the
// cipher, signature and KDF interfaces. Bind those calls to Node's OpenSSL.
import { registerHooks } from "node:module";
import { createCipheriv, createDecipheriv, createHmac, createPublicKey, hkdfSync,
  verify, generateKeyPairSync, diffieHellman } from "node:crypto";

const shim = new URL("../../../packages/host-node/src/lith/crypto.mjs", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === shim) return { url: import.meta.url, shortCircuit: true };
    return next(specifier, context);
  }
});

export const toHex = bytes => Buffer.from(bytes).toString("hex");
export const sha1 = "sha1", sha256 = "sha256", sha384 = "sha384", sha512 = "sha512";
export const hmac = (alg, key, data) => createHmac(alg, key).update(data).digest();
export const hkdf = (alg, key, salt, info, size) => hkdfSync(alg, key, salt, info, size);

function cipher(name) {
  return {
    seal(key, iv, msg, aad) {
      const c = createCipheriv(name, key, iv);
      c.setAAD(aad);
      return Buffer.concat([c.update(msg), c.final(), c.getAuthTag()]);
    },
    open(key, iv, sealed, aad) {
      const c = createDecipheriv(name, key, iv);
      c.setAAD(aad);
      c.setAuthTag(sealed.slice(-16));
      return Buffer.concat([c.update(sealed.slice(0, -16)), c.final()]);
    }
  };
}
export const aes128Gcm = cipher("aes-128-gcm"), aes256Gcm = cipher("aes-256-gcm");
export const chacha20Poly1305 = cipher("chacha20-poly1305");

function publicKey(prefix, raw) {
  return createPublicKey({ key: Buffer.concat([Buffer.from(prefix, "hex"), raw]), type: "spki", format: "der" });
}
export const ed25519 = {
  verify(raw, msg, sig) { return verify(null, msg, publicKey("302a300506032b6570032100", raw), sig); }
};
export const p256 = {
  verify(raw, msg, sig) {
    const key = publicKey("3059301306072a8648ce3d020106082a8648ce3d030107034200", raw);
    return verify("sha256", msg, { key, dsaEncoding: "ieee-p1363" }, sig);
  }
};
export function x25519() {
  const pair = generateKeyPairSync("x25519");
  return {
    publicKey: () => pair.publicKey.export({ format: "der", type: "spki" }).slice(-32),
    agree: raw => diffieHellman({ privateKey: pair.privateKey, publicKey: publicKey("302a300506032b656e032100", raw) })
  };
}
