// What `lith --version` prints. It reads one file of the prefix and loads nothing else of the toolchain.
import { existsSync, readFileSync } from "lith:fs";
import { arch, platform } from "lith:process";
import { RELEASE_FILE } from "../../compiler/src/host/commands/toolchain.ts";
import { rustTriple } from "../../compiler/src/util/target.ts";
import { join } from "./host-path.ts";
import { prefixRoot } from "./prefix.ts";

/** `lith <version> <target>`. The version is that of the release the prefix was installed from. A checkout has none, and neither has a
 * `lith` alone, in no prefix. */
export function versionLine(): string {
  const file = join(prefixRoot(), RELEASE_FILE);
  // A checkout writes "dev" (tools/build/previous.mjs)
  const version = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { version?: string }).version : undefined;
  const said = version === undefined ? "(unknown version)" : version === "dev" ? "(checkout)" : version;
  return `lith ${said} ${rustTriple(platform, arch)}`;
}
