import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync, zstdCompressSync, zstdDecompressSync } from "lith:compress";
const d = new TextDecoder();
console.log(d.decode(gunzipSync(gzipSync("abc"))));
console.log(d.decode(brotliDecompressSync(brotliCompressSync("abc"))));
console.log(d.decode(zstdDecompressSync(zstdCompressSync("abc"))));
