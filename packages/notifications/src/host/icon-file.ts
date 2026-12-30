// Linux and Windows: the notification server reads the icon from a file after the notice was handed over.
import type { Source } from "@lapisui/capability-types";
import { hash } from "lith:crypto";
import { chmod, mkdir, rename, stat, writeFile } from "lith:fs";
import { homedir, tmpdir } from "lith:os";
import { pathToFileURL } from "lith:path";
import { env, platform } from "lith:process";
import { iconBytes } from "./icon.js";

/** The file: URL of the icon in a file of the user's, named by its content, so that a repeated icon takes no more space. */
export async function iconUrl(icon: Source): Promise<string> {
  const bytes = await iconBytes(icon);
  const base = platform === "win32" ? tmpdir() : env["XDG_RUNTIME_DIR"] || `${homedir()}/.cache`;
  const dir = `${base}/lith-notices`;
  const name = [...hash("sha256", bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  const path = `${dir}/${name}.png`;
  if (await stat(path, { throwIfNoEntry: false }) === undefined) {
    await mkdir(dir, { recursive: true });
    await chmod(dir, 0o700);
    const part = `${path}.${Math.floor(Math.random() * 1e9)}.part`;
    await writeFile(part, bytes);
    await rename(part, path);
  }
  return pathToFileURL(path).href;
}
