import { stdout } from "lith:process";

async function run() {
  const writer = stdout().getWriter();
  const bytes = new Uint8Array(new SharedArrayBuffer(7));
  Atomics.store(bytes, 1, 65);
  Atomics.store(bytes, 2, 66);
  Atomics.store(bytes, 3, 10);
  console.log("before", Atomics.load(bytes, 2));
  const view = bytes.subarray(1, 4);
  await writer.write(view);
  console.log("exchange", Atomics.exchange(bytes, 1, 67));
  await writer.write(view);
  await writer.close();
  console.log("after", Atomics.load(bytes, 1));
}
void run();
