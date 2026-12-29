// lith:fs asynchronous stat / mkdir / readdir / rename / copyFile / realpath / rm / rmdir under
// out/tmp/lith-fs-async-ops/ (expected is node:fs/promises).
import * as fs from "lith:fs";
const dir = "out/tmp/lith-fs-async-ops";

async function attempt(label: string, p: Promise<unknown>): Promise<void> {
  try {
    await p;
    console.log(label, "ok");
  } catch (e) {
    console.log(label, (e as Error).message);
  }
}

async function main(): Promise<void> {
  console.log("mkdir", await fs.mkdir(`${dir}/a/b`, { recursive: true }), await fs.mkdir(`${dir}/a/b`, { recursive: true }));
  console.log("mkdir plain", await fs.mkdir(`${dir}/c`));
  await fs.writeFile(`${dir}/a/f.txt`, "12345");
  const st = await fs.stat(`${dir}/a/f.txt`);
  console.log("stat", st.size, st.isFile(), (await fs.stat(`${dir}/a`)).isDirectory(), (await fs.lstat(`${dir}/a`)).isDirectory());
  for (const e of (await fs.readdir(`${dir}/a`, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) console.log("entry", e.name, e.isFile(), e.isDirectory());
  await fs.copyFile(`${dir}/a/f.txt`, `${dir}/a/g.txt`);
  await fs.rename(`${dir}/a/g.txt`, `${dir}/h.txt`);
  console.log("moved", await fs.readFile(`${dir}/h.txt`, "utf8"), fs.existsSync(`${dir}/a/g.txt`));
  const real = await fs.realpath(`${dir}/a/./b/..`);
  console.log("realpath", real.endsWith("/out/tmp/lith-fs-async-ops/a"));
  await attempt("stat missing", fs.stat(`${dir}/nope`));
  await attempt("mkdir exists", fs.mkdir(`${dir}/c`));
  await attempt("rename missing", fs.rename(`${dir}/nope`, `${dir}/x`));
  await attempt("copyFile missing", fs.copyFile(`${dir}/nope`, `${dir}/x`));
  await attempt("realpath missing", fs.realpath(`${dir}/nope`));
  await attempt("rm missing", fs.rm(`${dir}/nope`));
  await attempt("rm dir", fs.rm(`${dir}/a`));
  await attempt("rmdir full", fs.rmdir(`${dir}/a`));
  await fs.rmdir(`${dir}/c`);
  await fs.rm(`${dir}/a`, { recursive: true });
  await fs.rm(`${dir}/nope`, { force: true });
  console.log("left", (await fs.readdir(dir)).sort().join(","));
}
main();
