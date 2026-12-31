// readdir gives the names in the order of their bytes. None differs from another in its case alone, which a Mac does not tell apart.
import * as fs from "lith:fs";

const dir = "readdir-sorted-dir";
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir);
for (const name of ["b", "a", "C", "_", "10", "9", "é", "z", "D", "aa", "a.b", "\uffee", "😀", ".h"]) fs.writeFileSync(dir + "/" + name, "");
fs.mkdirSync(dir + "/m");
console.log(fs.readdirSync(dir).join());
console.log(fs.readdirSync(dir, { withFileTypes: true }).map(e => e.name + (e.isDirectory() ? "/" : "")).join());
console.log((await fs.readdir(dir)).join());
console.log((await fs.readdir(dir, { withFileTypes: true })).map(e => e.name).join());
fs.rmSync(dir, { recursive: true });
