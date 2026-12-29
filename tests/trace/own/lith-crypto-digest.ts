// lith:crypto digests against node:crypto's createHash (expected is Node): every algorithm in both spellings, empty input,
// multi-byte and lone-surrogate UTF-8, byte views with an offset, large inputs, and incremental updates in many pieces.
import { createHash, digest, toHex } from "lith:crypto";
import type { Algorithm } from "lith:crypto";

const ALGS: Algorithm[] = ["SHA-1", "SHA-256", "SHA-384", "SHA-512"];
const NODE_NAMES: Algorithm[] = ["sha1", "sha256", "sha384", "sha512"];

const inputs: string[] = ["", "abc", "héllo wörld", "中文字符 ✓", "emoji 😀🎉 and 𝄞", "lone \uD800 high, lone \uDC00 low", "a\u0000b"];

for (let a = 0; a < ALGS.length; a++) {
  const alg = ALGS[a]!;
  for (const s of inputs) console.log(alg, JSON.stringify(s), toHex(digest(alg, s)));
  const empty = digest(alg, new Uint8Array(0));
  console.log(alg, "empty bytes", empty.length, toHex(empty));
  console.log(alg, "node name same", toHex(digest(NODE_NAMES[a]!, "abc")) === toHex(digest(alg, "abc")));
}

// Bytes: a view with an offset digests only its own bytes; strings are UTF-8.
const all = new Uint8Array(256);
for (let i = 0; i < 256; i++) all[i] = i;
console.log("bytes 0..255", toHex(digest("SHA-256", all)));
console.log("subarray 10..42", toHex(digest("SHA-256", all.subarray(10, 42))));
console.log("utf8 = bytes", toHex(digest("SHA-256", "é")) === toHex(digest("SHA-256", new Uint8Array([0xc3, 0xa9]))));
console.log("toHex", toHex(new Uint8Array([0, 1, 15, 16, 127, 128, 254, 255])), JSON.stringify(toHex(new Uint8Array(0))));
console.log("digest length", digest("SHA-1", "x").length, digest("SHA-256", "x").length, digest("SHA-384", "x").length, digest("SHA-512", "x").length);

// Large inputs: 3 MiB of pseudo-random bytes and a 1.4 MB string of multi-byte characters.
const big = new Uint8Array(3 * 1024 * 1024 + 7);
let seed = 12345;
for (let i = 0; i < big.length; i++) {
  seed = (seed * 75 + 74) % 65537;
  big[i] = seed & 255;
}
let piece = "";
for (let i = 0; i < 100; i++) piece += "αβγ😀" + i;
let bigText = "";
for (let i = 0; i < 1000; i++) bigText += piece;
console.log("big text length", bigText.length);
for (const alg of ALGS) console.log(alg, "big bytes", toHex(digest(alg, big)), "big text", toHex(digest(alg, bigText)));

// Incremental: pieces of every size (including empty), mixed strings and bytes, the same as one call.
const h = createHash("sha256");
let offset = 0;
let size = 0;
while (offset < big.length) {
  const end = Math.min(big.length, offset + size);
  h.update(big.subarray(offset, end));
  offset = end;
  size = (size * 7 + 3) % 5000;
}
console.log("incremental big", toHex(h.digest()) === toHex(digest("SHA-256", big)));

const mixed = createHash("sha1").update("héllo ").update(new Uint8Array([0xe4, 0xb8, 0x96])).update("").update("界 😀");
console.log("mixed", toHex(mixed.digest()), toHex(digest("sha1", "héllo 世界 😀")));

const many = createHash("SHA-512");
for (let i = 0; i < 10000; i++) many.update(String(i)).update("\0");
let joined = "";
for (let i = 0; i < 10000; i++) joined += String(i) + "\0";
const manyBytes = many.digest();
console.log("many updates", manyBytes.length, toHex(manyBytes) === toHex(digest("SHA-512", joined)), toHex(manyBytes).slice(0, 32));

// The input is copied at update: changing the bytes afterwards does not change the digest.
const buf = new Uint8Array([1, 2, 3]);
const copied = createHash("sha256").update(buf);
buf[0] = 99;
console.log("copied at update", toHex(copied.digest()) === toHex(digest("sha256", new Uint8Array([1, 2, 3]))));

// Errors with Node's messages.
const done = createHash("sha384").update("x");
done.digest();
try {
  done.update("y");
  console.log("no error");
} catch (e) {
  console.log("update after digest:", (e as Error).message);
}
try {
  toHex(done.digest());
  console.log("no error");
} catch (e) {
  console.log("digest twice:", (e as Error).message);
}
