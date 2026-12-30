// `lith inspect record dump` without a live worktree session reads the ring the dead session left behind.
import { inspectCommand } from "./inspect.ts";
import type { CliHost } from "../cli-host.ts";
import type { WatchSupport } from "../cli-host.ts";
import { posixDirname } from "../../fe/spec/module-keys.ts";
import { dumpFromDisk, parseDuration } from "../inspector/record-offline.ts";
import { recordFs } from "../inspector/record-fs.ts";
import { Args } from "./args.ts";

export async function inspectOrOffline(host: CliHost, watch: WatchSupport, args: readonly string[]): Promise<unknown> {
  const dump = args[0] === "record" && args[1] === "dump";
  // A live session has its own ring only; the one before it is on disk
  if (dump && args.includes("--prev")) return offlineDump(host, args.slice(2));
  try {
    return await inspectCommand(host.control, host.cwd(), watch, args);
  } catch (error) {
    if (!dump || (error as { exitCode?: number }).exitCode !== 2) throw error;
    return offlineDump(host, args.slice(2));
  }
}

function offlineDump(host: CliHost, rest: readonly string[]): unknown {
  const args = new Args(rest, ["--prev"], ["--last"]);
  args.count(0);
  const last = args.get("--last");
  const seconds = last === undefined ? undefined : parseDuration(last);
  const prev = args.has("--prev");
  for (let dir = host.cwd(); ; dir = posixDirname(dir)) {
    const root = host.join(dir, ".lith", "records");
    if (host.exists(root)) {
      const summary = dumpFromDisk(recordFs(host), root, prev ? "ring-prev" : "ring", seconds, Date.now());
      return { ...summary, offline: true };
    }
    if (host.exists(host.join(dir, ".git")) || posixDirname(dir) === dir) throw Error("No flight recorder ring found. Start lith dev.");
  }
}
