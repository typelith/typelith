// lith:fs synchronous functions under out/tmp/lith-fs-sync/ (expected is node:fs).
import * as fs from "lith:fs";
const dir = "out/tmp/lith-fs-sync";

fs.writeFileSync(`${dir}/a.txt`, "hello\n");
fs.appendFileSync(`${dir}/a.txt`, "world ✓ é\n");
console.log(JSON.stringify(fs.readFileSync(`${dir}/a.txt`, "utf8")));
const bytes = fs.readFileSync(`${dir}/a.txt`);
console.log(bytes.length, bytes[0], bytes[bytes.length - 1]);
fs.writeFileSync(`${dir}/b.bin`, new Uint8Array([0, 1, 2, 255]));
console.log(Array.from(fs.readFileSync(`${dir}/b.bin`)).join(","));
fs.appendFileSync(`${dir}/c.txt`, "created by append");
console.log(fs.readFileSync(`${dir}/c.txt`, "utf8"));

console.log("exists", fs.existsSync(`${dir}/a.txt`), fs.existsSync(`${dir}/nope`), fs.existsSync(dir));
const st = fs.statSync(`${dir}/a.txt`)!;
console.log("stat", st.size, st.isFile(), st.isDirectory(), st.isSymbolicLink(), st.nlink, (st.mode & 0o777) !== 0);
console.log("stat dir", fs.statSync(dir)!.isDirectory(), fs.lstatSync(dir)!.isFile());
console.log("stat missing", fs.statSync(`${dir}/nope`, { throwIfNoEntry: false }), fs.statSync(`${dir}/a.txt/x`, { throwIfNoEntry: false }));
fs.utimesSync(`${dir}/a.txt`, 1000.5, 2000.25);
const t = fs.statSync(`${dir}/a.txt`)!;
console.log("utimes", t.atimeMs, t.mtimeMs);

console.log("mkdir", fs.mkdirSync(`${dir}/d/e/f`, { recursive: true }), fs.mkdirSync(`${dir}/d/e/f`, { recursive: true }));
console.log("mkdir plain", fs.mkdirSync(`${dir}/g`));
fs.writeFileSync(`${dir}/d/e/f/x.txt`, "x");
console.log("readdir", fs.readdirSync(dir).sort().join(","));
for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) console.log("entry", e.name, e.isFile(), e.isDirectory(), e.isSymbolicLink(), e.parentPath === dir);

fs.copyFileSync(`${dir}/a.txt`, `${dir}/copy.txt`);
console.log("copy", fs.readFileSync(`${dir}/copy.txt`, "utf8").length);
fs.renameSync(`${dir}/copy.txt`, `${dir}/moved.txt`);
console.log("rename", fs.existsSync(`${dir}/copy.txt`), fs.existsSync(`${dir}/moved.txt`));
const real = fs.realpathSync(`${dir}/d/e/../e/./f`);
console.log("realpath", real.startsWith("/"), real.endsWith("/out/tmp/lith-fs-sync/d/e/f"));
console.log("realpath lexical", fs.realpathSync(`${dir}/nope/..`) === fs.realpathSync(dir));

fs.unlinkSync(`${dir}/moved.txt`);
fs.rmdirSync(`${dir}/g`);
fs.rmSync(`${dir}/d`, { recursive: true });
fs.rmSync(`${dir}/nope`, { force: true });
fs.rmSync(`${dir}/b.bin`);
console.log("after rm", fs.readdirSync(dir).sort().join(","));
