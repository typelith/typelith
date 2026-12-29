import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Compare bytes, including license files. A check never creates output directories.
export function emit(path, content, check) {
  const file = path instanceof URL ? fileURLToPath(path) : path;
  if (existsSync(file) && readFileSync(file).equals(Buffer.from(content))) return false;
  if (check) throw new Error(file + " is stale");
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, content);
  renameSync(tmp, file);
  return true;
}
