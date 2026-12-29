import { createReadonlyFs } from "../../compiler/src/driver/project/readonly-fs.ts";
import { existsSync, readFileSync, realpathSync, statSync } from "lith:fs";

export function createNativeReadonlyFs() {
  return createReadonlyFs({
    bytes: path => readFileSync(path),
    text: path => readFileSync(path, "utf8"),
    stat: path => statSync(path),
    realpath: path => existsSync(path) ? realpathSync(path) : path,
  });
}
