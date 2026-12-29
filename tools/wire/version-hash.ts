// Standard SHA-256 schema version hashing via `@typelith/compiler/hir/shared/hash` (`#digest`: Node `node:crypto` / native `ring`).
// Zero hand-rolled hash functions, 100% dual-host & `tsconfig.erasable.json` clean.

import { Sha256 } from "../../packages/compiler/src/hir/shared/hash.ts";

/** Computes a deterministic 32-bit unsigned fingerprint over length-framed schema tokens using standard SHA-256. */
export function schemaHash32(domain: string, parts: readonly (string | number)[]): number {
  const h = new Sha256();
  h.updateFramedUtf8(`lith-wire:${domain}`);
  for (const part of parts) {
    if (typeof part === "number") {
      h.updateU32LE(1).updateU32LE(part >>> 0);
    } else {
      h.updateU32LE(2).updateFramedUtf8(part);
    }
  }
  const hex = h.digestHex();
  return Number.parseInt(hex.slice(0, 8), 16) >>> 0;
}

/** Folds a 16-bit major version with a 16-bit SHA-256 structural digest: `(major << 16) | sha256_16`. */
export function foldSchemaVersion(major: number, domain: string, parts: readonly (string | number)[]): number {
  if (!Number.isInteger(major) || major < 0 || major > 0xffff) {
    throw new RangeError(`major version must be in 0..65535, got ${major}`);
  }
  const digest = schemaHash32(domain, parts);
  return (((major & 0xffff) << 16) | (digest & 0xffff)) >>> 0;
}

export function formatHex32(u: number): string {
  return `0x${(u >>> 0).toString(16).padStart(8, "0")}`;
}
