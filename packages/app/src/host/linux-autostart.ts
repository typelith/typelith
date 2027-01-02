// XDG autostart (Desktop Application Autostart Specification): $XDG_CONFIG_HOME/autostart/<name>.desktop. The file is the
// state: present and not Hidden / X-GNOME-Autostart-enabled=false is enabled.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "lith:fs";
import { homedir } from "lith:os";
import { join } from "lith:path";
import { env, execPath } from "lith:process";
import { appName, launchPath, oldAppName } from "./linux-files.js";
import { autostartEntry, autostartStatusOf, starts } from "./linux-map.js";

function entryPath(name: string): string {
  return join(env["XDG_CONFIG_HOME"] || join(homedir(), ".config"), "autostart", `${name}.desktop`);
}

/** The entry an earlier version wrote for this program under another name; that name was shared, so only one that starts this program is ours. */
function oldEntry(): string | null {
  const name = oldAppName();
  if (name === null) return null;
  const path = entryPath(name);
  return existsSync(path) && starts(readFileSync(path, "utf8"), execPath) ? path : null;
}

async function get(): Promise<boolean> {
  const path = existsSync(entryPath(appName())) ? entryPath(appName()) : oldEntry();
  return autostartStatusOf(path !== null ? readFileSync(path, "utf8") : undefined);
}

async function set(enabled: boolean, opts?: { args?: readonly string[] }): Promise<void> {
  const path = entryPath(appName()), old = oldEntry();
  if (enabled) {
    // an entry the user turned off stays off
    if (existsSync(path) && !autostartStatusOf(readFileSync(path, "utf8"))) throw new PlatformError("SYSTEM_POLICY", "the user turned the autostart of this application off");
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, autostartEntry(appName(), launchPath(), opts?.args ?? []));
  } else if (existsSync(path)) {
    rmSync(path);
  }
  if (old !== null) rmSync(old);
}

export const autostart: Contract.Autostart = { get, set };
