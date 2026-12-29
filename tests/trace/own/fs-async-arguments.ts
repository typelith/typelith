// A bad argument of an asynchronous file function rejects its promise; it does not throw at the call.
import * as fs from "lith:fs";

const remote = new URL("https://example.org/x");
const calls: [string, () => Promise<unknown>][] = [
  ["mkdir mode", () => fs.mkdir("x", { mode: -1 })],
  ["unlink", () => fs.unlink(remote)],
  ["mkdir", () => fs.mkdir(remote)],
  ["rm", () => fs.rm(remote)],
  ["rmdir", () => fs.rmdir(remote)],
  ["rename", () => fs.rename("a", remote)],
  ["copyFile", () => fs.copyFile(remote, "b")],
  ["realpath", () => fs.realpath(remote)],
  ["link", () => fs.link("a", remote)],
  ["readlink", () => fs.readlink(remote)],
  ["chmod", () => fs.chmod(remote, 0o600)],
  ["utimes", () => fs.utimes(remote, 1, 1)],
  ["missing", () => fs.unlink("/no/such/file")],
];
for (const [name, call] of calls) {
  let p: Promise<unknown>;
  try { p = call(); } catch (e) { console.log(name, "threw", (e as Error).name); continue; }
  console.log(name, await p.then(() => "resolved", (e: unknown) => "rejected " + (e as Error).name));
}
