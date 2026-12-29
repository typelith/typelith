import { Os } from "lith:internal:system";
import { fileURLToPath } from "../lith/path.js";

/** The path a file API is given as a string or a file: URL, which has this system's form. */
export function __pathOf(path: string | URL): string {
  return typeof path === "string" ? path : fileURLToPath(path, { windows: Os.platform() === "windows" });
}
