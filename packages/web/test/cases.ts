import { createHash, hash, randomBytes, randomInt, randomUUIDv7, timingSafeEqual, toHex } from "lith:crypto";
import { TextLineStream, JsonLinesStream, ServerSentEventStream, HexDecoderStream, HexEncoderStream } from "lith:encoding";
import { basename, dirname, extname, format, isAbsolute, join, normalize, parse, posix, win32 } from "lith:path";

for (const input of ["", "abc", "a".repeat(55), "b".repeat(56), "a".repeat(63), "c".repeat(64),
  "a".repeat(65), "emoji 😀🎉 and 𝄞", "lone \uD800 high, lone \uDC00 low"]) {
  console.log(toHex(hash("SHA-256", input)));
}
const million = new Uint8Array(1000000).fill(97);
const h = createHash("sha256").update("a").update("");
for (let i = 1; i < million.length; i += 119) h.update(million.subarray(i, i + 119));
console.log(h.digest("hex"));
console.log(toHex(createHash("SHA-256").update(million).digest()));
try { h.digest(); } catch (e) { console.log((e as Error).message); }
try { h.update(""); } catch (e) { console.log((e as Error).message); }

const first = randomUUIDv7();
const now = Date.now();
while (Date.now() === now) { /* UUIDv7 only orders distinct milliseconds. */ }
const second = randomUUIDv7();
console.log(first.length, first[14], "89ab".includes(first[19]!), first < second);
console.log(randomBytes(65537).length, randomInt(-4, -3), randomInt(1));
console.log(timingSafeEqual(new Uint8Array([3]), new Uint8Array([3])), timingSafeEqual(new Uint8Array([1]), new Uint8Array([3])));

const path = join("/files", "archive", "..", "a.tar.gz");
console.log(path, dirname(path), basename(path, ".gz"), extname(path), format(parse(path)));
console.log(normalize("../a//b/../"), isAbsolute(path), posix.join("a", "..", "b"));
console.log(win32.join("C:\\a", "..", "b.txt"), win32.basename("D:\\a\\b.txt"));

function chunks(parts: string[]): ReadableStream<string> {
  return new ReadableStream<string>({ start(c) { for (const part of parts) c.enqueue(part); c.close(); } });
}
async function streams(): Promise<void> {
  const source = chunks(["a\r", "", "\nb\n\nc\rd\r\n", "last\r"]);
  for await (const line of source.pipeThrough(new TextLineStream())) console.log(JSON.stringify(line));
  for await (const item of chunks(['{"n":', "1}\r", "\nfalse"]).pipeThrough(new JsonLinesStream())) {
    console.log(JSON.stringify(item));
  }
  const events = chunks(["\ufeffid: 7\r", "\nretry: 25\revent: add\ndata: x\r", "\ndata: y\r\rdata: lost"]);
  for await (const event of events.pipeThrough(new ServerSentEventStream())) {
    console.log(event.id, event.event, JSON.stringify(event.data), event.retry);
  }
  let hex = "";
  for await (const piece of chunks(["0", "ABcF", "f"]).pipeThrough(new HexDecoderStream()).pipeThrough(new HexEncoderStream())) {
    hex += piece;
  }
  console.log(hex);
}
streams();
