// lith:process spawnPiped: synchronous round trips over a child's stdin / stdout (length-prefixed frames through cat, like
// a language server), end of file, exit status, kill and start-up failure (expected is the Node implementation over a worker).
import * as process from "lith:process";

const td = new TextDecoder();
const te = new TextEncoder();

function frame(text: string): Uint8Array {
  const body = te.encode(text);
  const out = new Uint8Array(4 + body.length);
  out[0] = body.length & 255;
  out[1] = (body.length >> 8) & 255;
  out[2] = (body.length >> 16) & 255;
  out[3] = (body.length >> 24) & 255;
  out.set(body, 4);
  return out;
}

function readFrame(child: process.PipedChildProcess): string {
  const head = child.readExactSync(4);
  const n = head[0]! | (head[1]! << 8) | (head[2]! << 16) | (head[3]! << 24);
  return td.decode(child.readExactSync(n));
}

const cat = process.spawnPiped("cat");
console.log("pid", cat.pid > 0);
for (const msg of ["hello", "", "✓ unicode", "x".repeat(70000)]) {
  cat.writeSync(frame(msg));
  const back = readFrame(cat);
  console.log("frame", back.length, back === msg);
}
cat.writeSync("raw");
console.log("read", td.decode(cat.readExactSync(3)));
cat.closeStdin();
console.log("eof", cat.readSync().length);
const st = cat.waitSync();
console.log("wait", st.status, st.signal);

const sh = process.spawnPiped("sh", ["-c", "read line; echo \"got $line\"; exit 7"]);
sh.writeSync("abc\n");
console.log(JSON.stringify(td.decode(sh.readExactSync(8))));
try {
  sh.readExactSync(10);
} catch (e) {
  console.log("short read", (e as Error).message.startsWith("EOF"));
}
const s2 = sh.waitSync();
console.log("wait", s2.status, s2.signal);

const sleeper = process.spawnPiped("sleep", ["10"]);
sleeper.kill();
const s3 = sleeper.waitSync();
console.log("killed", s3.status, s3.signal);

const err = process.spawnPiped("sh", ["-c", "echo to-stderr >&2; echo to-stdout"], { stderr: "ignore" });
console.log(JSON.stringify(td.decode(err.readExactSync(10))));
console.log("wait", err.waitSync().status);

try {
  process.spawnPiped("/no/such/command");
} catch (e) {
  console.log("missing", (e as Error).message);
}
