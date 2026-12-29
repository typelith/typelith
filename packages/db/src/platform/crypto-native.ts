import { hash, toHex } from "lith:crypto";

export function digestHex(algorithm: "sha256", data: string | Uint8Array): string {
  return toHex(hash(algorithm, data));
}
