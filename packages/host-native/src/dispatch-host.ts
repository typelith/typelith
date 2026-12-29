// The files and the environment of this process, as dispatch.ts reads them.
import { existsSync, readdirSync, readFileSync, realpathSync } from "lith:fs";
import { homedir } from "lith:os";
import { cwd, env, execPath, platform } from "lith:process";
import type { DispatchHost } from "./dispatch.ts";
import { dirname, join } from "./host-path.ts";

const realpath = (path: string): string | undefined => (existsSync(path) ? realpathSync(path) : undefined);

export function dispatchHost(): DispatchHost {
  return {
    env: name => env[name], homeDir: homedir(), cwd: cwd(), exe: realpathSync(execPath),
    exeSuffix: platform === "win32" ? ".exe" : "",
    join, dirname, realpath,
    read: path => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
    versionOf(prefix) {
      const root = join(prefix, "lib", "lith");
      if (!existsSync(root)) return undefined;
      for (const target of readdirSync(root)) {
        const manifest = join(root, target, "manifest.json");
        if (existsSync(manifest)) return (JSON.parse(readFileSync(manifest, "utf8")) as { lithVersion?: string }).lithVersion;
      }
      return undefined;
    },
  };
}
