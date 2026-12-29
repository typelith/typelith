// FileHandle.close resolves after the operations under way on the handle (expected is node:fs).
import * as fs from "lith:fs";
const dir = "out/tmp/fs-handle-close-waits";
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const size = 64 * 1024 * 1024;

const code = async (run: () => Promise<unknown>): Promise<string> => {
  try { await run(); return "done"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
};

const out = await fs.open(`${dir}/big`, "w");
const written = out.write(new Uint8Array(size).fill(7));
await out.close();
console.log("written when close resolves:", fs.statSync(`${dir}/big`)!.size === size);
console.log((await written).bytesWritten === size, await code(() => out.write(new Uint8Array(1))));

const input = await fs.open(`${dir}/big`, "r");
const buffer = new Uint8Array(size);
const read = input.read(buffer);
await input[Symbol.asyncDispose]();
console.log("read when the dispose resolves:", buffer[0], buffer[size - 1]);
console.log((await read).bytesRead === size, await code(() => input.read(new Uint8Array(1))));

const idle = await fs.open(`${dir}/big`, "r");
await idle.close();
console.log("nothing under way", await code(() => idle.sync()));
fs.rmSync(dir, { recursive: true, force: true });
