import { pathToFileURL } from "node:url";
import { compileSource } from "./front-end.mjs";

/** Ask the front end, including the real checker, what the entry file itself declares. */
export async function binding(file) {
  const source = typeof file === "string" ? pathToFileURL(file) : file;
  const fe = await compileSource(source, { stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith", "lith.ffi"]);
  return fe.moduleFiles.get(fe.program.entryModules[0]).native;
}
