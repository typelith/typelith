import { SecretKey, sha256, hash, createHash, hmac, hkdf, pbkdf2, randomUUIDv7, randomInt, timingSafeEqual, toHex, ed25519, aes128Gcm, x25519 } from "lith:crypto";
import { brotliCompressSync, brotliDecompressSync, zstdCompress, zstdDecompress } from "lith:compress";
import { Zip } from "lith:archive";

async function main(): Promise<void> {
  const data = new TextEncoder().encode("abc");
  using key = SecretKey.from(new Uint8Array(16));
  console.log(toHex(hash("sha256", data)));
  console.log(createHash("sha256").update("a").update("bc").digest("hex"));
  console.log(toHex(hmac(sha256, "key", data)));
  using derived = hkdf(sha256, key, data, data, 16);
  const derivedBytes = derived.exportBytes();
  console.log(toHex(derivedBytes));
  derivedBytes.fill(0);
  using stretched = pbkdf2(sha256, "password", data, 100, 16);
  const stretchedBytes = stretched.exportBytes();
  console.log(toHex(stretchedBytes));
  stretchedBytes.fill(0);
  const uuid = randomUUIDv7();
  console.log(uuid.length, uuid[14], "89ab".includes(uuid[19]!), randomInt(7,8));
  using privateKey = ed25519.generate();
  const signature = ed25519.sign(privateKey, data);
  console.log(ed25519.verify(ed25519.publicKey(privateKey), data, signature));
  const nonce = new Uint8Array(12);
  const sealed = aes128Gcm.seal(key, nonce, data, data);
  console.log(timingSafeEqual(aes128Gcm.open(key, nonce, sealed, data), data));
  using a = x25519();
  using b = x25519();
  const pub = a.publicKey();
  using left = a.agree(b.publicKey());
  using right = b.agree(pub);
  console.log(left.equals(right));
  console.log(toHex(brotliDecompressSync(brotliCompressSync(data))));
  console.log(toHex(await zstdDecompress(await zstdCompress(data))));
  const archive = new Zip(Zip.pack([{ name: "dir/abc", data }, { name: "empty", data: "" }]));
  console.log(archive.names().join(","), toHex(archive.read("dir/abc")));
}
main();
