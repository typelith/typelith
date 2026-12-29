# Web Crypto

This document lists what `crypto.subtle` supports, where it differs from the specification and Node, and how to keep binaries small. It is for people who use cryptography in a program.

The semantics (formats, parameters, errors) are in `packages/std/src/crypto/subtle*.ts`. Keys and primitives are in `crates/lith-crypto-rt`, which uses `ring`. It is a crate of its own, so a program that only computes digests does not link HTTP or TLS.

`lith:crypto` is a separate, smaller interface with hashes, AEAD ciphers and key agreement; see the [standard library overview](overview.md).

## Algorithms

The set is what `ring` provides, the same on every platform.

| Algorithm | Operations | Key formats |
| --- | --- | --- |
| SHA-1, SHA-256, SHA-384, SHA-512 | `digest` | |
| HMAC (all four digests) | generate, sign, verify | `raw`, `jwk` |
| AES-GCM 128, 256 | generate, encrypt, decrypt, wrap, unwrap | `raw`, `jwk` |
| HKDF, PBKDF2 (all four digests) | `deriveBits`, `deriveKey` | `raw` import only, not extractable |
| ECDSA P-256 with SHA-256, P-384 with SHA-384 | generate, sign, verify | `raw` (public), `spki`, `pkcs8`, `jwk` |
| Ed25519 | generate, sign, verify | `raw` (public), `spki`, `pkcs8`, `jwk` |
| RSASSA-PKCS1-v1_5, RSA-PSS (SHA-256, 384, 512) | sign, verify; **no key generation** | `spki`, `pkcs8`, `jwk` |

**Not supported:** RSA-OAEP, ECDH, X25519, AES-CBC, AES-CTR, AES-KW, RSA key generation and every other name. `ring` allows an ECDH or X25519 private key to be used once only and never stored or exported, which `CryptoKey` cannot express.

- An unsupported algorithm rejects with `NotSupportedError` naming it. This is checked before parameters, key format, key data and usages. The one earlier check: `generateKey` with an unknown string in `keyUsages` rejects with `TypeError`, as in Node.
- Generate RSA keys with another tool and load them with `importKey`.
- The type declarations do not list unsupported algorithms. Because names are strings, such a call type-checks and fails at run time.

## Differences and limits

All of these reject with `NotSupportedError`.

| Area | Limit |
| --- | --- |
| ECDSA | Only the two curve and digest pairs above; no P-521 |
| AES-GCM | No 192-bit keys; the IV is 12 bytes; the tag is 128 bits |
| RSA | Modulus of 2048 bits or more; public keys up to 8192 bits, private up to 4096; public exponent at least 65537; no more than two primes; no SHA-1 signatures |
| RSA-PSS | `saltLength` equals the digest length |
| EC points | Compressed points are not accepted |
| ECDSA `pkcs8` | The private key must include its public key |
| HMAC | The key length is a multiple of 8 bits |

Two further differences:

- Importing an ECDSA public key that is not on the curve succeeds, and `verify` then returns `false`. Node rejects the import with `DataError`.
- HKDF accepts `info` longer than 1024 bytes. Node rejects it with `OperationError`.

## Only the algorithms you use are linked

`importKey`, `generateKey`, `deriveKey` and `unwrapKey` choose code by algorithm name. Other operations use the code carried by the key.

If the algorithm is written **as a literal at the call site**, only that one is linked:

```ts
await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); // HMAC only

const algorithm = { name: "HMAC", hash: "SHA-256" };
await crypto.subtle.importKey("raw", bytes, algorithm, false, ["sign"]);                         // everything
```

- A variable, spread, cast or function parameter links every algorithm. The behaviour is still decided by the name at run time.
- `hash` takes no part in the choice: HMAC brings all four digests.
- To choose an algorithm from configuration and stay small, write one branch per algorithm with a literal in each.

## Key material

- Keys live in native objects and are cleared when the object is released. A `CryptoKey` cannot be constructed and printing it does not show the key.
- Error messages are fixed text, with at most the algorithm, usage or format name.
- Not cleared: the expanded key schedules inside `ring`, arrays that the caller passed in, exported results and strings inside a `jwk`.
- Every decryption failure is the same `OperationError`.

## Threads

PBKDF2 runs on a background thread pool. All other operations run on the calling thread and return a resolved promise.

## Tests

| Files | Content |
| --- | --- |
| `tests/webcrypto/wpt-vectors.ts` | Vectors from Web Platform Tests, with `NotSupportedError` expected for the gaps above |
| `tests/webcrypto/wyche-*.ts` | Project Wycheproof vectors |
| `tests/webcrypto/{interop,errors,unsupported,secrets}.ts` | Exchange with Node, error names and order, and that no key material appears in output |
| `tests/wpt/webcrypto/` | Digest and random vectors, and the generators |
| `packages/compiler/test/e2e-subtle-*.test.mjs` | Runs the above and checks which native entries each algorithm reaches |

See [testing](../architecture/testing.md).
