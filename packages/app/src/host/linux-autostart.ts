// XDG autostart (Desktop Application Autostart Specification): $XDG_CONFIG_HOME/autostart/<name>.desktop. The file is the
// state: present and not Hidden / X-GNOME-Autostart-enabled=false is "enabled".
import type * as Contract from "../contract.d.ts";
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

export async function autostartStatus(): Promise<Contract.AutostartStatus> {
  const path = existsSync(entryPath(appName())) ? entryPath(appName()) : oldEntry();
  return autostartStatusOf(path !== null ? readFileSync(path, "utf8") : undefined);
}
autostartStatus satisfies typeof Contract.autostartStatus;

export async function setAutostart(enabled: boolean, opts?: { args?: readonly string[] }): Promise<Contract.AutostartStatus> {
  const path = entryPath(appName()), old = oldEntry();
  if (enabled) {
    // an entry the user turned off stays off, as on Windows
    if (existsSync(path) && autostartStatusOf(readFileSync(path, "utf8")) === "disabled") return "disabled";
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, autostartEntry(appName(), launchPath(), opts?.args ?? []));
  } else if (existsSync(path)) {
    rmSync(path);
  }
  if (old !== null) rmSync(old);
  return autostartStatus();
}
setAutostart satisfies typeof Contract.setAutostart;
