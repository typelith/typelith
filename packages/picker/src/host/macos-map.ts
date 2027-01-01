import { PlatformError } from "@lapisui/capability-types";
import type { FileType } from "../contract.ts";

export type Tag = "image" | "movie" | "audio" | "text" | "mime" | "extension";

/** A dynamic MIME type alone would hide files the user asked for. An extension can still identify them. */
export function filterTypes<T>(types: readonly FileType[] | undefined, resolve: (tag: Tag, value: string) => T | undefined): T[] {
  const allowed: T[] = [];
  for (const type of types ?? []) {
    for (const key of Object.keys(type.accept)) {
      const mime = key.trim().toLowerCase();
      if (mime === "*/*") return [];
      const tag = mime === "image/*" ? "image" : mime === "video/*" ? "movie" : mime === "audio/*" ? "audio" : mime === "text/*" ? "text" : "mime";
      const before = allowed.length;
      const known = mime === "" || (tag === "mime" && mime.endsWith("/*")) ? undefined : resolve(tag, mime);
      if (known !== undefined) allowed.push(known);
      for (const ext of type.accept[key] ?? []) {
        const clean = ext.trim().replace(/^\*?\./, "");
        if (clean.includes("*")) return [];
        if (clean === "") continue;
        const found = resolve("extension", clean);
        if (found !== undefined) allowed.push(found);
      }
      if (allowed.length === before) return [];
    }
  }
  return allowed;
}

/** NSApplication.ModalResponse from a file panel. */
export function accepted(response: bigint): boolean {
  if (response === 0n || response === -1001n) return false; // cancel, abort
  if (response === 1n) return true;
  throw new PlatformError("INTERNAL", "unexpected panel response");
}
