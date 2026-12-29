import { layerFile, verifyContent } from "../../driver/toolchain/cas/layers.ts";
import { decodePacket } from "../cdp.ts";
// Hydration is reachable only from toolchain prepare/use/import. No bundle
// path or member type is passed to the platform archive utilities.
export interface SourceIO {
  platform: string;
  arch: string;
  read(path: string): Uint8Array;
  digest(bytes: Uint8Array): string;
  decompress(bytes: Uint8Array): Uint8Array;
}
export interface Remote { kind: string; url: string }
interface Descriptor {
  mediaType?: string;
  digest: string;
  size: number;
  annotations?: Record<string, string>;
  platform?: { os: string; architecture: string };
}
/** Host layer roles of a toolchain release: installed under bin/, lib/, share/. */
export const HOST_ROLES: ReadonlySet<string> = new Set(["host-lith", "host-llvm", "host-intl-datagen", "host-std"]);
const LAYER_ROLES: ReadonlySet<string> = new Set([...HOST_ROLES, "target-manifest", "target-shard", "target-allocator", "target-inspect-std"]);
export interface Layer {
  role: string;
  path: string | undefined;
  executable: boolean;
  shard: string | undefined;
  read(): Promise<Uint8Array>;
}

export function unpack(tar: Uint8Array): Map<string, Uint8Array> {
  return new Map([...unpackMembers(tar)].map(([key, member]) => [key, member.data]));
}

/** ustar members with their mode's execute bits (header offset 100): the archive, not the member's name, says what runs. */
export function unpackMembers(tar: Uint8Array): Map<string, { readonly data: Uint8Array; readonly executable: boolean }> {
  const files = new Map<string, { readonly data: Uint8Array; readonly executable: boolean }>();
  const decoder = new TextDecoder();
  for (let i = 0; i < tar.length;) {
    const h = tar.subarray(i, i + 512);
    if (h.length !== 512) throw Error("Truncated tar header");
    if (h.every(b => b === 0)) break;
    const field = (at: number, n: number) => decoder.decode(h.subarray(at, at + n)).split("\0")[0]!;
    const octal = (at: number, n: number) => {
      const s = field(at, n).trim();
      if (!/^[0-7]+$/.test(s)) throw Error("Invalid tar field");
      return parseInt(s, 8);
    };
    if (octal(148, 8) !== h.reduce((sum, b, j) => sum + (j >= 148 && j < 156 ? 32 : b), 0)) throw Error("Bad tar checksum");
    const size = octal(124, 12);
    const key = [field(345, 155), field(0, 100)].filter(s => !!s).join("/").replace(/^\.\//, "");
    i += 512;
    if (i + size > tar.length) throw Error("Truncated tar data");
    if (h[156] !== 53) {
      if (![0, 48].includes(h[156]!) || files.has(key) || /[\\:]/.test(key) ||
          key.split("/").some(part => ["", "..", "."].includes(part))) throw Error("Invalid toolchain member");
      files.set(key, { data: tar.subarray(i, i + size), executable: (octal(100, 8) & 0o111) !== 0 });
    }
    i += Math.ceil(size / 512) * 512;
  }
  return files;
}

/** A layer of hundreds of MB takes as long as it takes: what ends an attempt is this long without a byte. */
const STALLED_MS = 60_000, ATTEMPTS = 3;

async function download(url: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiting = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(new Error("Toolchain source sent nothing for 60 s")), STALLED_MS);
    };
    let status = 0;
    try {
      waiting();
      const response = await fetch(url, { redirect: "error", signal: stop.signal,
        headers: { accept: "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/octet-stream" } });
      status = response.status;
      if (!response.ok) throw Error("Toolchain HTTP " + status);
      const parts: Uint8Array[] = [];
      let size = 0;
      for (const reader = response.body!.getReader(); ;) {
        const part = await reader.read();
        if (part.done) break;
        waiting();
        parts.push(part.value);
        size += part.value.length;
      }
      const all = new Uint8Array(size);
      let at = 0;
      for (const part of parts) { all.set(part, at); at += part.length; }
      return all;
    } catch (e) {
      // What the server says it does not have, it will not have the next time either
      if (attempt === ATTEMPTS || (status >= 400 && status < 500)) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

export async function source(io: SourceIO, config: Remote | undefined, version: string, target: string, bundle?: string): Promise<Layer[]> {
  const offline = bundle ? unpack(io.decompress(io.read(bundle))) : undefined;
  const oci = !offline && config?.kind === "oci";
  if (!offline && !["https", "oci"].includes(config?.kind ?? "")) throw Error("Configure a toolchain source");
  async function get(name: string): Promise<Uint8Array> {
    if (offline) {
      const bytes = offline.get(name);
      if (!bytes) throw Error("Missing bundle member " + name);
      return bytes;
    }
    const url = new URL(config!.url.replace(/\/$/, "") + "/" + name);
    if (url.protocol !== "https:") throw Error("Expected HTTPS toolchain source");
    return await download(url.href);
  }
  async function blob(d: Descriptor, manifest = false): Promise<Uint8Array> {
    if (!/^sha256:[a-f0-9]{64}$/.test(d.digest)) throw Error("Invalid layer digest");
    const path = oci ? (manifest ? "manifests/" : "blobs/") + d.digest : "blobs/sha256/" + d.digest.slice(7);
    const bytes = await get(path);
    verifyContent(d.digest, d.size, io.digest(bytes), bytes.length);
    return bytes;
  }
  const decoder = new TextDecoder();
  const index = decodePacket(decoder.decode(await get(oci ? "manifests/" + version : "index.json"))) as { manifests: Descriptor[] };
  const layers: Layer[] = [];
  for (const item of index.manifests) {
    const host = item.platform?.os === (io.platform === "win32" ? "windows" : io.platform) && item.platform?.architecture === (io.arch === "x64" ? "amd64" : io.arch);
    if (!host && item.annotations?.["dev.lith.target"] !== target) continue;
    const manifest = decodePacket(decoder.decode(await blob(item, true))) as { layers: Descriptor[] };
    for (const d of manifest.layers) {
      const a = d.annotations;
      if (!a || (a["dev.lith.target"] ? a["dev.lith.target"] !== target : !host)) continue;
      const role = a["dev.lith.role"];
      if (!role) throw Error("Missing layer role");
      if (!LAYER_ROLES.has(role)) throw Error("Unknown layer role " + role);
      const file = layerFile(d.mediaType, a);
      layers.push({ role, path: file?.path, executable: file?.executable ?? false, shard: a["dev.lith.shard"], async read() {
        const raw = io.decompress(await blob(d));
        if (file) verifyContent("sha256:" + file.sha256, file.size, io.digest(raw), raw.length);
        return raw;
      } });
    }
  }
  return layers;
}
