import { digest, toHex } from "lith:crypto";
import { argv } from "lith:process";

/** Neither a path nor an application id contains a NUL. An empty scope is distinct from an absent one. */
export function instanceDigest(app: string, scope?: string): string {
  return toHex(digest("sha256", scope === undefined ? app : app + "\0" + scope));
}

export const activationArgs = (args?: readonly string[]): readonly string[] => args ?? argv.slice(2);
