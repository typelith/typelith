// lith:fs synchronous failures throw an Error with Node's message (out/tmp/lith-fs-sync-errors/; expected is node:fs).
import * as fs from "lith:fs";
const dir = "out/tmp/lith-fs-sync-errors";
const cwd = fs.realpathSync(".");

function attempt(label: string, f: () => void): void {
  try {
    f();
    console.log(label, "ok");
  } catch (e) {
    console.log(label, e instanceof Error, (e as Error).message.split(cwd).join("<cwd>"));
  }
}

fs.writeFileSync(`${dir}/f`, "x");
fs.mkdirSync(`${dir}/d/sub`, { recursive: true });
attempt("readFileSync", (): void => { fs.readFileSync(`${dir}/nope`, "utf8"); });
attempt("readFileSync dir", (): void => { fs.readFileSync(`${dir}/d`, "utf8"); });
attempt("readFileBytesSync", (): void => { fs.readFileSync(`${dir}/nope`); });
attempt("writeFileSync", (): void => fs.writeFileSync(`${dir}/no/x`, "x"));
attempt("appendFileSync", (): void => fs.appendFileSync(`${dir}/no/x`, "x"));
attempt("statSync", (): void => { fs.statSync(`${dir}/nope`); });
attempt("lstatSync", (): void => { fs.lstatSync(`${dir}/nope`); });
attempt("mkdirSync exists", (): void => { fs.mkdirSync(`${dir}/d`); });
attempt("mkdirSync parent", (): void => { fs.mkdirSync(`${dir}/no/x`); });
attempt("mkdirSync file", (): void => { fs.mkdirSync(`${dir}/f`, { recursive: true }); });
attempt("mkdirSync notdir", (): void => { fs.mkdirSync(`${dir}/f/g`, { recursive: true }); });
attempt("readdirSync", (): void => { fs.readdirSync(`${dir}/nope`); });
attempt("readdirSync file", (): void => { fs.readdirSync(`${dir}/f`, { withFileTypes: true }); });
attempt("rmSync", (): void => fs.rmSync(`${dir}/nope`));
attempt("rmSync dir", (): void => fs.rmSync(`${dir}/d`));
attempt("rmSync dir force", (): void => fs.rmSync(`${dir}/d`, { force: true }));
attempt("rmSync notdir force", (): void => fs.rmSync(`${dir}/f/x`, { force: true }));
attempt("rmdirSync", (): void => fs.rmdirSync(`${dir}/nope`));
attempt("rmdirSync full", (): void => fs.rmdirSync(`${dir}/d`));
attempt("unlinkSync", (): void => fs.unlinkSync(`${dir}/nope`));
// EPERM on macOS and EISDIR on Linux, as in Node
attempt("unlinkSync dir", (): void => {
  try { fs.unlinkSync(`${dir}/d`); }
  catch (e) { throw new Error((e as Error).message.replace("EPERM: operation not permitted", "EISDIR: illegal operation on a directory")); }
});
attempt("renameSync", (): void => fs.renameSync(`${dir}/nope`, `${dir}/x`));
attempt("copyFileSync", (): void => fs.copyFileSync(`${dir}/nope`, `${dir}/x`));
attempt("realpathSync", (): void => { fs.realpathSync(`${dir}/nope/deeper`); });
attempt("utimesSync", (): void => fs.utimesSync(`${dir}/nope`, 1, 2));
console.log("existsSync", fs.existsSync(`${dir}/nope`), fs.existsSync(`${dir}/f/x`));
try {
  fs.readFileSync(`${dir}/nope`);
} catch (e) {
  console.log("readFileBytesSync code", typeof e === "object" && e !== null && "code" in e ? e.code : undefined);
}

// A failure of two paths: `path` is the source and `dest` the destination, from the sync and the promise form.
type Fields = { code?: string; syscall?: string; path?: string; dest?: string };
function fields(label: string, e: unknown): void {
  const x = e as Fields;
  console.log(label, x.code, x.syscall, x.path?.split(cwd).join("<cwd>"), x.dest?.split(cwd).join("<cwd>"));
}
const nope = `${dir}/nope`;
try { fs.renameSync(nope, `${dir}/x`); } catch (e) { fields("renameSync", e); }
try { fs.copyFileSync(nope, `${dir}/x`); } catch (e) { fields("copyFileSync", e); }
try { fs.linkSync(nope, `${dir}/x`); } catch (e) { fields("linkSync", e); }
try { fs.symlinkSync("target", `${dir}/f`); } catch (e) { fields("symlinkSync", e); }
attempt("symlinkSync exists", (): void => fs.symlinkSync("target", `${dir}/f`));
await fs.rename(nope, `${dir}/x`).catch((e: unknown): void => fields("rename", e));
await fs.copyFile(nope, `${dir}/x`).catch((e: unknown): void => fields("copyFile", e));
await fs.link(nope, `${dir}/x`).catch((e: unknown): void => fields("link", e));
await fs.symlink("target", `${dir}/f`).catch((e: unknown): void => fields("symlink", e));

// An empty path is no directory, also when the parents may be made.
attempt("mkdirSync empty", (): void => { fs.mkdirSync("", { recursive: true }); });
try { fs.mkdirSync("", { recursive: true }); } catch (e) { fields("mkdirSync empty", e); }
await fs.mkdir("", { recursive: true }).then((): void => console.log("mkdir empty ok"), (e: unknown): void => fields("mkdir empty", e));
