// fs error messages are made by the guest from the host's structured errors
// and must read like Node's: code, description, syscall and path; a path with NUL bytes is a
// TypeError with the path quoted like util.inspect.
import * as fs from "lith:fs";
import * as process from "lith:process";
const dir = "out/tmp/io-error-texts";
function show(e: unknown): void {
  console.log(e instanceof Error, (e as Error).name, JSON.stringify((e as Error).message));
}
async function main(): Promise<void> {
  await fs.writeFile(`${dir}/f.txt`, "data");
  await fs.readFile(dir, "utf8").catch(show); // EISDIR, read
  await fs.readdir(`${dir}/f.txt`).catch(show); // ENOTDIR, scandir
  // unlink of a directory is EPERM on macOS and EISDIR on Linux, as in Node
  const reason = process.platform === "darwin" ? "EPERM: operation not permitted" : "EISDIR: illegal operation on a directory";
  await fs.unlink(dir).catch((e) => {
    const message = (e as Error).message, expected = `${reason}, unlink '${dir}'`;
    console.log(e instanceof Error, (e as Error).name, message === expected ? "unlink of a directory, as on this system" : JSON.stringify(message));
  });
  await fs.writeFile(dir, "x").catch(show); // EISDIR, open
  await fs.readFile(`${dir}/f.txt/x`, "utf8").catch(show); // ENOTDIR, open
  await fs.appendFile(`${dir}/missing/f.txt`, "x").catch(show); // ENOENT, open
  await fs.readFile(`${dir}/a\u0000b`, "utf8").catch(show); // TypeError: null bytes
  await fs.readFile(`${dir}/it's "q"\u0000`, "utf8").catch(show); // quoting in the inspected path
  console.log(await fs.readFile(`${dir}/f.txt`, "utf8"));
  console.log((await fs.readdir(dir)).sort().join(","));
}
main();
