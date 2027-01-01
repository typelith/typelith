import { digest, toHex } from "lith:crypto";
import { argv } from "lith:process";
import type { Activation, Instance } from "../contract.d.ts";
import type { Feed } from "@lapisui/capability-types";

/** Neither a path nor an application id contains a NUL. An empty scope is distinct from an absent one. */
export function instanceDigest(app: string, scope?: string): string {
  return toHex(digest("sha256", scope === undefined ? app : app + "\0" + scope));
}

export const activationArgs = (args?: readonly string[]): readonly string[] => args ?? argv.slice(2);

export function primary(activations: Feed<Activation>): Instance {
  const close = (): Promise<void> => activations.close();
  return { isPrimary: true, activations, close, [Symbol.asyncDispose]: close };
}
