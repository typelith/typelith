// lith:fs writeFileSync / appendFileSync with Node's third argument: "utf8" or { encoding } (G-STD-004; expected is node:fs).
import * as fs from "lith:fs";
const dir = "out/tmp/lith-fs-write-encoding";

fs.writeFileSync(`${dir}/a.txt`, "plain ✓\n", "utf8");
fs.appendFileSync(`${dir}/a.txt`, "dash é\n", "utf-8");
console.log(JSON.stringify(fs.readFileSync(`${dir}/a.txt`, "utf8")));

fs.writeFileSync(`${dir}/a.txt`, "object 日本\n", { encoding: "utf8" });
fs.appendFileSync(`${dir}/a.txt`, "object dash\n", { encoding: "utf-8" });
fs.appendFileSync(`${dir}/a.txt`, "empty options\n", {});
console.log(JSON.stringify(fs.readFileSync(`${dir}/a.txt`, "utf8")));

const opts: fs.WriteFileOptions = { encoding: "utf8" };
fs.writeFileSync(`${dir}/b.txt`, "via variable", opts);
console.log(fs.readFileSync(`${dir}/b.txt`, "utf8"));

// Node ignores the encoding for bytes.
fs.writeFileSync(`${dir}/c.bin`, new Uint8Array([0, 1, 254, 255]), "utf8");
console.log(Array.from(fs.readFileSync(`${dir}/c.bin`)).join(","));
console.log(fs.readFileSync(`${dir}/a.txt`).length);
