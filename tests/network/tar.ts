import { Tar } from "lith:archive";
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "lith:fs";
import { pid, sleep, sleepSync } from "lith:process";

async function main(): Promise<void> {
  const root = "out/tar-" + pid;
  mkdirSync(root);
  try {
    mkdirSync(root + "/source");
    writeFileSync(root + "/source/file", "archive");
    const large = new Uint8Array(262145).fill(65);
    writeFileSync(root + "/source/large", large);
    for (const gzip of [false, true]) {
      const pipe = new TransformStream<Uint8Array, Uint8Array>();
      const target = root + "/" + String(gzip);
      const unpack = Tar.unpack(pipe.readable, target, { gzip });
      await Tar.pack(root + "/source", pipe.writable, { gzip });
      await unpack;
      const copy = readFileSync(target + "/large");
      if (copy.length !== large.length || copy[large.length - 1] !== 65) throw new Error("short tar entry");
      console.log(gzip, readFileSync(target + "/file", "utf8"));
    }
    mkdirSync(root + "/source/keep");
    mkdirSync(root + "/source/skip");
    writeFileSync(root + "/source/keep/nested", "yes");
    writeFileSync(root + "/source/skip/hidden", "no");
    for (const gzip of [false, true]) {
      const visited: string[] = [];
      const pipe = new TransformStream<Uint8Array, Uint8Array>();
      const target = root + "/filtered-" + String(gzip);
      const unpack = Tar.unpack(pipe.readable, target, { gzip });
      await Tar.pack(root + "/source", pipe.writable, {
        gzip,
        include(path: string): boolean {
          visited.push(path);
          return path !== "skip" && path !== "file";
        },
      });
      await unpack;
      if (visited.sort().join(",") !== "file,keep,keep/nested,large,skip") throw new Error("wrong visits " + visited.join(","));
      if (existsSync(target + "/skip") || existsSync(target + "/file")) throw new Error("excluded entry packed");
      if (readFileSync(target + "/keep/nested", "utf8") !== "yes" || readFileSync(target + "/large").length !== large.length) {
        throw new Error("missing included file");
      }
    }
    const failure = new Error("stop packing");
    let aborted = false;
    let failed = false;
    let calls = 0;
    const output = new WritableStream<Uint8Array>({
      abort(reason: unknown): void { aborted = reason === failure; },
    });
    try {
      await Tar.pack(root + "/source", output, {
        include(): boolean { calls++; throw failure; },
      });
    } catch (error) { failed = error === failure; }
    if (!aborted || !failed || calls !== 1 || output.locked) throw new Error("lost filter exception");

    const locked = new WritableStream<Uint8Array>();
    const writer = locked.getWriter();
    let visits = 0;
    const packing = Tar.pack(root + "/source", locked, { include() { visits++; return true; } });
    sleepSync(100); // Let a started packer queue its first entry before promise reactions run.
    try {
      await packing;
      throw new Error("packed into a locked stream");
    } catch (e) {
      if (!(e instanceof TypeError) || e.message !== "pipeTo: the WritableStream is locked") throw e;
    } finally {
      writer.releaseLock();
    }
    await sleep(50);
    if (visits !== 0) throw new Error("filter ran on a locked stream");

    // A worker failure must reject the pipe even when all writes were acknowledged.
    const invalid = new ReadableStream<Uint8Array>({
      start(c): void { c.enqueue(new Uint8Array([31, 139])); c.close(); },
    });
    let rejected = false;
    try { await Tar.unpack(invalid, root + "/bad", { gzip: true }); }
    catch { rejected = true; }
    if (!rejected) throw new Error("accepted truncated gzip");
    rejected = false;
    try { await Tar.pack(root + "/missing", new WritableStream<Uint8Array>()); }
    catch { rejected = true; }
    if (!rejected) throw new Error("missing directory packed as empty stream");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
main();
