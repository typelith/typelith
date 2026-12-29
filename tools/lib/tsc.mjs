// TypeScript as it is published, for tests that ask what an editor or a web project says of a package. Programs that Typelith compiles
// are checked by its own checker (checker.mjs).
import { execFile } from "node:child_process";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const bin = join(resolve(import.meta.dirname, "../.."), "node_modules/typescript7/bin/tsc");

/** { stdout, code }. A TypeScript that does not start or is ended by a signal throws. */
export async function tsc(args, { cwd } = {}) {
  try { return { code: 0, ...await promisify(execFile)(process.execPath, [bin, ...args], { cwd, encoding: "utf8", maxBuffer: 16 << 20 }) }; }
  catch (error) {
    if (!Number.isInteger(error.code) || error.signal) throw error;
    return error;
  }
}
