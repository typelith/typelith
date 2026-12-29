// lith:process spawnPiped: a frame larger than both pipes together goes through cat in one write without the two
// processes waiting on each other (the child's stdout is drained while we write), several frames can be written before any is
// read, and with several children open at once each sees end of file as soon as its own stdin is closed (no write end leaks
// into a sibling). Expected is the Node implementation over a worker.
import * as process from "lith:process";

function pattern(n: number, seed: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 255;
  return out;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function drain(child: process.PipedChildProcess): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const chunk = child.readSync();
    if (chunk.length === 0) break;
    parts.push(chunk);
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const cat = process.spawnPiped("cat");
const big = pattern(900000, 7);
cat.writeSync(big);
console.log("big", same(cat.readExactSync(big.length), big));
for (let i = 0; i < 6; i++) cat.writeSync(pattern(50000, i));
let queued = true;
for (let i = 0; i < 6; i++) queued = same(cat.readExactSync(50000), pattern(50000, i)) && queued;
console.log("queued", queued);
cat.closeStdin();
console.log("eof", cat.readSync().length);
console.log("wait", cat.waitSync().status);

const kids: process.PipedChildProcess[] = [];
for (let i = 0; i < 4; i++) kids.push(process.spawnPiped("cat"));
const counter = process.spawnPiped("wc", ["-c"]);
for (let i = 0; i < 4; i++) kids[i]!.writeSync(pattern(40000 + i, 100 + i));
counter.writeSync(pattern(70001, 3));
for (let i = 0; i < 4; i++) {
  const kid = kids[i]!;
  kid.closeStdin();
  const got = drain(kid);
  console.log("child", i, got.length, same(got, pattern(40000 + i, 100 + i)), kid.waitSync().status);
}
counter.closeStdin();
console.log("wc", new TextDecoder().decode(drain(counter)).trim(), counter.waitSync().status);
