// lith:fs: creation modes and FileHandle.sync under out/tmp/lith-fs-mode-sync/ (expected is node:fs).
import * as fs from "lith:fs";
const dir = "out/tmp/lith-fs-mode-sync";
const mode = (name: string): string => (fs.statSync(`${dir}/${name}`)!.mode & 0o777).toString(8);

fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(`${dir}/private/inner`, { recursive: true, mode: 0o700 });
console.log("mkdir", mode("."), mode("private"), mode("private/inner"));
fs.mkdirSync(`${dir}/one`, { mode: 0o500 });
await fs.mkdir(`${dir}/two`, { mode: 0o700 });
console.log("mkdir one", mode("one"), mode("two"));
fs.mkdirSync(`${dir}/one`, { recursive: true, mode: 0o700 });
console.log("an existing directory keeps its mode", mode("one"));

fs.writeFileSync(`${dir}/a`, "a", { mode: 0o600 });
await fs.writeFile(`${dir}/b`, "b", { mode: 0o640 & ~0o040 });
fs.appendFileSync(`${dir}/c`, "c", { mode: 0o400 });
await fs.appendFile(`${dir}/d`, "d", { mode: 0o600 });
fs.writeFileSync(`${dir}/e`, "e", { flag: "wx", mode: 0o600 });
await fs.writeFile(`${dir}/f`, "f", { flag: "wx", mode: 0o400 });
console.log("files", ["a", "b", "c", "d", "e", "f"].map(mode).join());
fs.writeFileSync(`${dir}/a`, "again", { mode: 0o644 });
console.log("an existing file keeps its mode", mode("a"), fs.readFileSync(`${dir}/a`, "utf8"));
try { fs.writeFileSync(`${dir}/g`, "", { mode: -1 }); }
catch (e) { console.log(e instanceof RangeError, fs.existsSync(`${dir}/g`)); }

const file = await fs.open(`${dir}/h`, "wx", 0o600);
await file.write(new Uint8Array([1, 2, 3]));
await file.sync();
await file.datasync();
console.log("synced", mode("h"), fs.statSync(`${dir}/h`)!.size);
await file.close();
try { await file.sync(); }
catch (e) { console.log((e as { code?: string }).code); }
