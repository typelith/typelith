// Check subviews, continuation, empty input, aliasing and rejection against Node.
import { crc32, gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync, inflateRawSync } from "lith:compress";
import { readFile, readFileSync } from "lith:fs";

const data = new Uint8Array([0, 49, 50, 51, 52, 53, 54, 55, 56, 57, 0]).subarray(1, 10);
console.log(crc32(data), crc32(data.subarray(4), crc32(data.subarray(0, 4))), crc32("", 4294967295));
for (const bytes of [gunzipSync(gzipSync(data)), inflateSync(deflateSync(data)), inflateRawSync(deflateRawSync(data))]) {
  const alias = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
  console.log(bytes instanceof Uint8Array, bytes.length, crc32(bytes));
  alias[2] = 99;
  console.log(bytes[2], data[2]);
}
console.log(gunzipSync(gzipSync("")).length);
try { gunzipSync(data); } catch (e) { console.log("invalid gzip", e instanceof Error); }

const missing = "out/tmp/lith-compress-system/missing";
function failure(error: unknown): void {
  const e = error as { code: string; syscall: string; path: string; errno: number };
  console.log(error instanceof Error, e.code, e.syscall, e.path, e.errno);
}
try { readFileSync(missing); } catch (e) { failure(e); }
readFile(missing).catch(failure);
