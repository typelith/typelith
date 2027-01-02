import { inspect } from "lith:cli";
import {
  Hash,
  SecretKey,
  aes128Gcm,
  aes256Gcm,
  chacha20Poly1305,
  createHash,
  digest,
  ed25519,
  hash,
  hkdf,
  hmac,
  p256,
  pbkdf2,
  sha1,
  sha256,
  sha384,
  sha512,
  timingSafeEqual,
  toHex,
  x25519,
} from "lith:crypto";
import { open, readFileSync } from "lith:fs";
import { argv, platform } from "lith:process";
import { Worker } from "lith:worker";

function check(cond: boolean, what: string): void {
  if (!cond) throw new Error("FAIL: " + what);
}

function expectTypeError(fn: () => unknown, what: string): void {
  let caught: unknown = undefined;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  if (!(caught instanceof TypeError)) {
    throw new Error(`FAIL: ${what} expected TypeError, got ${inspect(caught)}`);
  }
}

function expectDataCloneError(fn: () => unknown, what: string): void {
  let caught: unknown = undefined;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  if (!(caught instanceof DOMException) || caught.name !== "DataCloneError") {
    throw new Error(`FAIL: ${what} expected DOMException DataCloneError, got ${inspect(caught)}`);
  }
}

function unhex(h: string): Uint8Array {
  return Uint8Array.fromHex(h);
}

function patternByte(i: number, seed: number): number {
  return ((i * 131 + 0x5d + seed * 17) ^ (i >>> 2)) & 0xff;
}

async function scanProcSelfMem(seed: number, len: number): Promise<{ hits: number; firstAddr: number }> {
  const maps = readFileSync("/proc/self/maps", "utf8");
  const regions: [number, number][] = [];
  for (const line of maps.split("\n")) {
    const space = line.indexOf(" ");
    if (space < 0) continue;
    const perms = line.slice(space + 1, space + 5);
    if (perms !== "rw-p") continue;
    if (line.includes("[vvar]") || line.includes("[vdso]") || line.includes(" /dev/")) continue;
    const range = line.slice(0, space);
    const dash = range.indexOf("-");
    const lo = parseInt(range.slice(0, dash), 16);
    const hi = parseInt(range.slice(dash + 1), 16);
    if (Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && hi > lo) {
      regions.push([lo, hi]);
    }
  }

  const b0 = patternByte(0, seed);
  const b1 = patternByte(1, seed);
  const chunk = new Uint8Array(65536);
  let hits = 0;
  let firstAddr = 0;
  const mem = await open("/proc/self/mem", "r");
  try {
    for (const [lo, hi] of regions) {
      const step = chunk.length - (len - 1);
      for (let addr = lo; addr < hi; addr += step) {
        const want = Math.min(chunk.length, hi - addr);
        if (want < len) break;
        let bytesRead = 0;
        try {
          bytesRead = (await mem.read(chunk, 0, want, addr)).bytesRead;
        } catch {
          break;
        }
        const limit = Math.min(bytesRead, addr + step < hi ? step + (len - 1) : bytesRead) - len;
        for (let i = 0; i <= limit; i++) {
          // Avoid double-counting matches in the overlap tail that the next step will start with.
          if (addr > lo && i < 0) continue;
          if (chunk[i] !== b0 || chunk[i + 1] !== b1) continue;
          let match = true;
          for (let j = 2; j < len; j++) {
            if (chunk[i + j] !== patternByte(j, seed)) {
              match = false;
              break;
            }
          }
          if (match) {
            // Only count each match once when stepping with overlap.
            if (addr + i >= addr + step && addr + step < hi) continue;
            hits++;
            if (firstAddr === 0) firstAddr = addr + i;
          }
        }
        chunk.fill(0);
      }
    }
  } finally {
    await mem.close();
    chunk.fill(0);
  }
  return { hits, firstAddr };
}

function vmaHasDontDump(addr: number): boolean {
  const smaps = readFileSync("/proc/self/smaps", "utf8");
  let inside = false;
  for (const line of smaps.split("\n")) {
    if (inside && line.startsWith("VmFlags:")) {
      return line.split(/\s+/).includes("dd");
    }
    const m = /^([0-9a-f]+)-([0-9a-f]+) /.exec(line);
    if (m) {
      const lo = parseInt(m[1]!, 16);
      const hi = parseInt(m[2]!, 16);
      inside = addr >= lo && addr < hi;
    }
  }
  return false;
}

async function testLinuxProcessMemory(seed: number): Promise<void> {
  if (platform !== "linux") return;
  const N = 64;
  const outer = new Uint8Array(N + 16).fill(0xaa);
  const sub = outer.subarray(8, 8 + N);
  for (let i = 0; i < N; i++) sub[i] = patternByte(i, seed);

  const key = SecretKey.from(sub);
  // Source subarray is zeroed; neighboring bytes outside the subarray remain untouched.
  check(sub.every((b) => b === 0), "SecretKey.from zeroes source subarray");
  check(outer.subarray(0, 8).every((b) => b === 0xaa), "prefix outside subarray untouched");
  check(outer.subarray(8 + N).every((b) => b === 0xaa), "suffix outside subarray untouched");

  const before = await scanProcSelfMem(seed, N);
  check(before.hits === 1, `control before close must find 1 copy in /proc/self/mem, found ${before.hits}`);
  check(vmaHasDontDump(before.firstAddr), "secret VMA must carry MADV_DONTDUMP (dd)");

  key.close();
  key.close(); // idempotent

  const after = await scanProcSelfMem(seed, N);
  check(after.hits === 0, `after close /proc/self/mem must find 0 copies, found ${after.hits}`);

  // exportBytes: one copy in the returned Uint8Array plus one in Secret; 0 in /proc/self/mem once both are cleared.
  const seedExport = seed + 2;
  const srcExport = new Uint8Array(N);
  for (let i = 0; i < N; i++) srcExport[i] = patternByte(i, seedExport);
  const expKey = SecretKey.from(srcExport);
  const exported = expKey.exportBytes();
  check((await scanProcSelfMem(seedExport, N)).hits === 2, "Secret + exportBytes buffer in /proc/self/mem");
  expKey.close();
  exported.fill(0);
  check((await scanProcSelfMem(seedExport, N)).hits === 0, "0 copies in /proc/self/mem after close and exported.fill(0)");

  // Also test `using` scope exit clears process memory immediately.
  const seed2 = seed + 1;
  {
    const buf = new Uint8Array(N);
    for (let i = 0; i < N; i++) buf[i] = patternByte(i, seed2);
    using scoped = SecretKey.from(buf);
    check(scoped.length === N, "scoped key length");
    check((await scanProcSelfMem(seed2, N)).hits === 1, "control inside using block");
  }
  check((await scanProcSelfMem(seed2, N)).hits === 0, "cleared on using block exit");
}

function testUsedAfterClose(): void {
  const raw = new Uint8Array(32).fill(0x42);
  const closed = SecretKey.from(raw);
  check(raw.every((b) => b === 0), "source array zeroed");
  using zeros = SecretKey.from(new Uint8Array(32));
  closed.close();

  const nonce = new Uint8Array(12);
  const data = new TextEncoder().encode("message");
  const aad = new Uint8Array(0);
  const validSealed = aes256Gcm.seal(zeros, nonce, data, aad);

  expectTypeError(() => closed.length, "closed.length");
  expectTypeError(() => closed.exportBytes(), "closed.exportBytes");
  expectTypeError(() => closed.equals(zeros), "closed.equals(other)");
  expectTypeError(() => zeros.equals(closed), "other.equals(closed)");
  expectTypeError(() => closed.equals(closed), "closed.equals(closed)");
  expectTypeError(() => aes128Gcm.seal(closed, nonce, data, aad), "aes128Gcm.seal(closed)");
  expectTypeError(() => aes128Gcm.open(closed, nonce, validSealed, aad), "aes128Gcm.open(closed)");
  expectTypeError(() => aes256Gcm.seal(closed, nonce, data, aad), "aes256Gcm.seal(closed)");
  expectTypeError(() => aes256Gcm.open(closed, nonce, validSealed, aad), "aes256Gcm.open(closed)");
  expectTypeError(() => chacha20Poly1305.seal(closed, nonce, data, aad), "chacha20Poly1305.seal(closed)");
  expectTypeError(() => chacha20Poly1305.open(closed, nonce, validSealed, aad), "chacha20Poly1305.open(closed)");
  expectTypeError(() => hmac(sha256, closed, data), "hmac(closed)");
  expectTypeError(() => hkdf(sha256, closed, aad, aad, 32), "hkdf(closed)");
  expectTypeError(() => pbkdf2(sha256, closed, data, 10, 32), "pbkdf2(closed)");

  const edClosed = ed25519.generate();
  edClosed.close();
  expectTypeError(() => ed25519.sign(edClosed, data), "ed25519.sign(closed)");
  expectTypeError(() => ed25519.publicKey(edClosed), "ed25519.publicKey(closed)");

  const p256Closed = p256.generate();
  p256Closed.close();
  expectTypeError(() => p256.sign(p256Closed, data), "p256.sign(closed)");
  expectTypeError(() => p256.publicKey(p256Closed), "p256.publicKey(closed)");
}

async function testConstructionPrintingJsonSpreadWorker(canaryAscii: string): Promise<void> {
  // Illegal construction at runtime.
  expectTypeError(() => new (SecretKey as unknown as new () => SecretKey)(), "new SecretKey()");
  expectTypeError(() => new (SecretKey as unknown as new (x: unknown) => SecretKey)({}), "new SecretKey({})");
  expectTypeError(() => SecretKey.from("not bytes" as unknown as Uint8Array), "SecretKey.from(string)");
  const fake: unknown = { length: 32 };
  expectTypeError(() => aes256Gcm.seal(fake as SecretKey, new Uint8Array(12), new Uint8Array(0), new Uint8Array(0)), "seal(fake)");
  expectTypeError(() => hmac(sha256, fake as SecretKey, new Uint8Array(0)), "hmac(fake)");
  expectTypeError(() => hkdf(sha256, fake as SecretKey, new Uint8Array(0), new Uint8Array(0), 32), "hkdf(fake)");
  expectTypeError(() => pbkdf2(sha256, fake as SecretKey, new Uint8Array(0), 1, 32), "pbkdf2(fake)");
  expectTypeError(() => ed25519.sign(fake as SecretKey, new Uint8Array(0)), "sign(fake)");

  const canary = new TextEncoder().encode(canaryAscii);
  using key = SecretKey.from(canary);
  check(canary.every((b) => b === 0), "canary source zeroed");

  // Printing in every way.
  check(inspect(key) === "SecretKey { length: 32 }", `inspect(key) === ${inspect(key)}`);
  check(inspect(key, { depth: 0 }) === "SecretKey { length: 32 }", "inspect depth 0");
  check(inspect({ nested: { key } }, { depth: 0 }) === "{ nested: [Object] }", "inspect nested depth 0");
  check(inspect({ key }) === "{ key: SecretKey { length: 32 } }", "inspect in object");
  check(String(key) === "[object SecretKey]", `String(key) === ${String(key)}`);
  console.log("print-log", key);
  console.error("print-error", key);
  console.warn("print-warn", key);
  console.info("print-info", key);
  console.debug("print-debug", key);
  console.dir(key);
  console.dir(key, { depth: null });
  console.log("print-fmt %s | %o | %O", key, key, key);

  // JSON and spread.
  expectTypeError(() => JSON.stringify(key), "JSON.stringify(key)");
  expectTypeError(() => JSON.stringify({ key }), "JSON.stringify({ key })");
  expectTypeError(() => JSON.stringify([key]), "JSON.stringify([key])");
  expectTypeError(() => console.log("%j", key), "console.log %j");
  check(Object.keys(key).length === 0, "Object.keys empty");
  check(Object.getOwnPropertyNames(key).length === 0, "getOwnPropertyNames empty");
  const spread = { ...key };
  check(Object.keys(spread).length === 0 && !(spread instanceof SecretKey), "object spread empty");
  expectTypeError(() => [...(key as unknown as Iterable<unknown>)], "array spread");

  // structuredClone and Worker.
  expectDataCloneError(() => structuredClone(key), "structuredClone(key)");
  expectDataCloneError(() => structuredClone({ key }), "structuredClone({ key })");
  expectDataCloneError(
    () => new Worker(new URL("./secret-key-worker.ts", import.meta.url), { workerData: key }),
    "Worker workerData SecretKey",
  );
  const worker = new Worker(new URL("./secret-key-worker.ts", import.meta.url));
  expectDataCloneError(() => worker.postMessage(key), "worker.postMessage(key)");
  expectDataCloneError(() => worker.postMessage({ key }), "worker.postMessage({ key })");
  const workerReply = await new Promise<unknown>((resolve, reject) => {
    worker.on("message", resolve);
    worker.on("error", reject);
  });
  check(workerReply === "DataCloneError", `worker postMessage reply: ${String(workerReply)}`);

  // Inspect after close still shows length only and does not throw.
  const closedCopy = SecretKey.generate(24);
  closedCopy.close();
  check(inspect(closedCopy) === "SecretKey { length: 24 }", "inspect closed key");
  console.log("print-closed", closedCopy);

  // Neither console.log/inspect nor structuredClone may probe internal property names on user objects.
  class GetterTrap {
    a = 1;
    get _lithPlatform(): never { throw new Error("unexpected _lithPlatform getter call"); }
  }
  const trap = new GetterTrap();
  check(inspect(trap) === "GetterTrap { a: 1 }", "GetterTrap inspect");
  console.log("print-trap", trap);
  check((structuredClone(trap) as { a: number }).a === 1, "GetterTrap structuredClone");
}

function testKnownVectors(): void {
  // Digests: FIPS 180-4 "abc".
  const abc = new TextEncoder().encode("abc");
  check(toHex(sha1.hash(abc)) === "a9993e364706816aba3e25717850c26c9cd0d89d", "sha1 abc");
  check(toHex(sha256.hash(abc)) === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "sha256 abc");
  check(
    toHex(sha384.hash(abc)) ===
      "cb00753f45a35e8bb5a03d699ac65007272c32ab0eded1631a8b605a43ff5bed8086072ba1e7cc2358baeca134c825a7",
    "sha384 abc",
  );
  check(
    toHex(sha512.hash(abc)) ===
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    "sha512 abc",
  );
  check(toHex(hash("sha256", "abc")) === toHex(digest("SHA-256", abc)), "hash/digest");
  check(createHash("sha256").update("a").update("bc").digest("hex") === toHex(new Hash(sha256).update(abc).digest()), "Hash");

  // SecretKey.equals constant-time equality and exportBytes.
  using k1 = SecretKey.from(unhex("000102030405060708090a0b0c0d0e0f"));
  using k2 = SecretKey.from(unhex("000102030405060708090a0b0c0d0e0f"));
  using k3 = SecretKey.from(unhex("000102030405060708090a0b0c0d0e0e"));
  using k4 = SecretKey.generate(32);
  check(k1.equals(k2) && k1.equals(k1), "equals true");
  check(!k1.equals(k3) && !k1.equals(k4), "equals false");

  // HMAC RFC 4231 Test Case 2 with string, Uint8Array, and SecretKey.
  const hmacMsg = "what do ya want for nothing?";
  const hmacWant = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
  using hmacSecret = SecretKey.from(new TextEncoder().encode("Jefe"));
  check(toHex(hmac(sha256, "Jefe", hmacMsg)) === hmacWant, "hmac string");
  check(toHex(hmac(sha256, new TextEncoder().encode("Jefe"), hmacMsg)) === hmacWant, "hmac bytes");
  check(toHex(hmac(sha256, hmacSecret, hmacMsg)) === hmacWant, "hmac SecretKey");

  // HKDF RFC 5869 Test Case 1 with Uint8Array and SecretKey, plus 0-length output.
  const ikmHex = "0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b";
  const hkdfSalt = unhex("000102030405060708090a0b0c");
  const hkdfInfo = unhex("f0f1f2f3f4f5f6f7f8f9");
  const hkdfWant = "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865";
  using ikmKey = SecretKey.from(unhex(ikmHex));
  using okmFromBytes = hkdf(sha256, unhex(ikmHex), hkdfSalt, hkdfInfo, 42);
  using okmFromKey = hkdf(sha256, ikmKey, hkdfSalt, hkdfInfo, 42);
  using okmEmpty = hkdf(sha256, ikmKey, hkdfSalt, hkdfInfo, 0);
  check(okmEmpty.length === 0, "hkdf 0 length");
  check(okmFromBytes.equals(okmFromKey), "hkdf bytes == SecretKey");
  const okmBytes = okmFromKey.exportBytes();
  check(toHex(okmBytes) === hkdfWant, "hkdf RFC 5869 vector");
  okmBytes.fill(0);

  // PBKDF2 RFC 6070 (SHA-1) and NIST (SHA-256) with string, Uint8Array, and SecretKey.
  const pbSalt = new TextEncoder().encode("salt");
  using pwKey = SecretKey.from(new TextEncoder().encode("password"));
  using pb1 = pbkdf2(sha1, "password", pbSalt, 2, 20);
  const pb1Bytes = pb1.exportBytes();
  check(toHex(pb1Bytes) === "ea6c014dc72d6f8ccd1ed92ace1d41f0d8de8957", "pbkdf2 sha1 RFC 6070");
  pb1Bytes.fill(0);
  using pb2Str = pbkdf2(sha256, "password", pbSalt, 1, 32);
  using pb2Bytes = pbkdf2(sha256, new TextEncoder().encode("password"), pbSalt, 1, 32);
  using pb2Key = pbkdf2(sha256, pwKey, pbSalt, 1, 32);
  check(pb2Str.equals(pb2Bytes) && pb2Str.equals(pb2Key), "pbkdf2 string == bytes == SecretKey");
  const pb2Out = pb2Key.exportBytes();
  check(toHex(pb2Out) === "120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b", "pbkdf2 sha256 vector");
  pb2Out.fill(0);

  // AES-128-GCM (NIST), AES-256-GCM (NIST), and ChaCha20-Poly1305 (RFC 8439 §2.8.2).
  using gcm128Key = SecretKey.from(new Uint8Array(16));
  check(
    toHex(aes128Gcm.seal(gcm128Key, new Uint8Array(12), new Uint8Array(16), new Uint8Array(0))) ===
      "0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf",
    "aes128Gcm NIST vector",
  );
  using gcm256Key = SecretKey.from(new Uint8Array(32));
  check(
    toHex(aes256Gcm.seal(gcm256Key, new Uint8Array(12), new Uint8Array(16), new Uint8Array(0))) ===
      "cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919",
    "aes256Gcm NIST vector",
  );
  using chachaKey = SecretKey.from(unhex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f"));
  const chachaNonce = unhex("070000004041424344454647");
  const chachaAad = unhex("50515253c0c1c2c3c4c5c6c7");
  const chachaPt = new TextEncoder().encode(
    "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
  );
  const chachaCt = chacha20Poly1305.seal(chachaKey, chachaNonce, chachaPt, chachaAad);
  check(
    toHex(chachaCt) ===
      "d31a8d34648e60db7b86afbc53ef7ec2a4aded51296e08fea9e2b5a736ee62d63dbea45e8ca9671282fafb69da92728b1a71de0a9e060b2905d6a5b67ecd3b3692ddbd7f2d778b8c9803aee328091b58fab324e4fad675945585808b4831d7bc3ff4def08e4b7a9de576d26586cec64b61161ae10b594f09e26a7e902ecbd0600691",
    "chacha20Poly1305 RFC 8439 vector",
  );
  check(timingSafeEqual(chacha20Poly1305.open(chachaKey, chachaNonce, chachaCt, chachaAad), chachaPt), "chacha20 open");

  // Ed25519 RFC 8032 §7.1 Test 1 via PKCS#8 v1 + generation/export round-trip.
  using edKnown = SecretKey.from(
    unhex("302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"),
  );
  const edPub = ed25519.publicKey(edKnown);
  check(toHex(edPub) === "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "ed25519 public key");
  const edSig = ed25519.sign(edKnown, new Uint8Array(0));
  check(
    toHex(edSig) ===
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    "ed25519 RFC 8032 signature",
  );
  check(ed25519.verify(edPub, new Uint8Array(0), edSig), "ed25519 verify");

  // P-256 generation, PKCS#8 export/import round-trip, sign and verify.
  using p256Key = p256.generate();
  const p256Pub = p256.publicKey(p256Key);
  const p256Pkcs8 = p256Key.exportBytes();
  using p256Reloaded = SecretKey.from(p256Pkcs8);
  check(p256Pkcs8.every((b) => b === 0), "p256 pkcs8 cleared by from");
  check(timingSafeEqual(p256.publicKey(p256Reloaded), p256Pub), "p256 reloaded public key");
  const p256Sig = p256.sign(p256Reloaded, abc);
  check(p256.verify(p256Pub, abc, p256Sig) && !p256.verify(p256Pub, new Uint8Array(1), p256Sig), "p256 sign/verify");

  // X25519 ephemeral agreement and disposal.
  using alice = x25519();
  using bob = x25519();
  const alicePub = alice.publicKey();
  const bobPub = bob.publicKey();
  using sharedA = alice.agree(bobPub);
  using sharedB = bob.agree(alicePub);
  check(sharedA.length === 32 && sharedA.equals(sharedB), "x25519 agree");
  let reused = false;
  try { alice.agree(bobPub); } catch { reused = true; }
  check(reused, "x25519 one-time use");
  const early = x25519();
  early.close();
  let afterClose = false;
  try { early.publicKey(); } catch { afterClose = true; }
  check(afterClose, "x25519 close");
}

function testHundredThousandKeys(): void {
  // 100,000 keys explicitly closed via `using`, plus 100,000 keys left to GC release.
  for (let i = 0; i < 100_000; i++) {
    using k = SecretKey.generate(32);
    if (k.length !== 32) throw new Error("bad length");
  }
  for (let i = 0; i < 100_000; i++) {
    const k = SecretKey.generate(32);
    if (k.length !== 32) throw new Error("bad length");
  }
}

const seed = Number(argv[2] ?? "91");
const canary = argv[3] ?? "K9x7Qv4mZ2pR8wL5nJ3tB6yH1cF0dG8a";
await testLinuxProcessMemory(seed);
testUsedAfterClose();
await testConstructionPrintingJsonSpreadWorker(canary);
testKnownVectors();
testHundredThousandKeys();
console.log("ALL_SECRET_KEY_TESTS_OK");
