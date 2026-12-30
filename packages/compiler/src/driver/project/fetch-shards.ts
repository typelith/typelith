import { fetchShards } from "../../host/commands/toolchain.ts";
import type { CliHost } from "../cli-host.ts";
import type { ShardIndex } from "../toolchain/archive.ts";
import { rustTriple } from "./prefix.ts";

/** Gets the selected shards that an installed toolchain does not have yet. In a prefix that no release was installed into nothing happens, and
 * `shardFiles` says what is missing. */
export async function ensureShards(host: CliHost, index: ShardIndex, selected: ReadonlyMap<string, string>): Promise<void> {
  const absent = [...index.keys].filter(([, slot]) => selected.has(slot) && index.slots.get(slot)!.library === undefined && !host.exists(host.join(index.dir, index.slots.get(slot)!.path))).map(([key]) => key);
  const prefix = host.toolchainOverrides().prefix ?? host.env("LITH_HOME");
  if (absent.length === 0 || prefix === undefined) return;
  const io = host.commands, home = host.env("LITH_DATA_DIR") ?? host.join(io.homedir(), ".lith");
  try {
    await fetchShards(io.manager, { home, cwd: host.cwd(), triple: rustTriple(host.platform, host.arch), env: name => host.env(name) }, prefix,
      index.target, absent, text => host.stderr(text));
  } catch (e) {
    throw new Error("error[LITH-TC-002]: the runtime for target '" + index.target + "' lacks " + absent.join(", ") + ", and it cannot be fetched: " + (e as Error).message
      + "\n  fix: run `lith toolchain prepare --all" + (index.target === rustTriple(host.platform, host.arch) ? "" : " --target " + index.target)
      + "` with a network, or `lith toolchain import <bundle>`", { cause: e });
  }
}
