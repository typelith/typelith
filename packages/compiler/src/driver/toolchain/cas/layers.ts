// Release v1 files are individually compressed. Only the outer offline
// bundle and legacy aggregate layers contain tar members.
export const FILE_MEDIA = "application/vnd.lith.file.v1+zstd";
export const NAPI_TABLES = ["napi.win.def", "napi.macos.sym", "napi.elf.list"] as const;

export function layerFile(media: string | undefined, a: Record<string, string>) {
  const path = a["dev.lith.path"];
  if (media === undefined && path === undefined && a["dev.lith.role"] !== "target-shard") return undefined;
  if (media === "application/vnd.oci.image.layer.v1.tar+zstd" && path === undefined) return undefined;
  if (media !== undefined && media !== FILE_MEDIA) throw Error("Unsupported layer media type " + media);
  if (media === FILE_MEDIA && !path) throw Error("Missing layer path");
  if (path !== undefined && path.split("/").some(part => !/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(part))) throw Error("Invalid layer path");
  const sha256 = a["dev.lith.unpacked.sha256"];
  const size = Number(a["dev.lith.unpacked.size"]);
  if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size < 0)
    throw Error("Invalid unpacked file descriptor");
  return { path, sha256, size, executable: a["dev.lith.executable"] === "1" };
}

// The streaming installer and the in-memory hosts supply the same final
// digest and byte count. Never publish either representation on mismatch.
export function verifyContent(id: string, size: number, sha256: string, bytes: number): void {
  if (id !== "sha256:" + sha256 || size !== bytes) throw Error("digest or length mismatch " + id);
}
