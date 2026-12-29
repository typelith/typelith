import { objectTarget, manifestOS } from "../../driver/toolchain/toolchain.ts";
import { decodePacket } from "../cdp.ts";
import type { LlvmSource } from "./llvm.ts";
import { client } from "./registry.ts";

// A toolchain release: an OCI index with one manifest for each platform. Its config is release.json, which says everything that a client has
// to know before it downloads a layer. A layer is a compressed tar with the paths of the prefix. The same files as a directory over HTTPS or as one
// tar are an offline source.

/** What a release consists of. The LLVM is not in it: release.json names the files of its publisher (llvm.ts). */
export const COMPONENTS = ["lith", "sdk", "runtime"] as const;
/** The layer `lith` is gzip: install.sh unpacks it on systems that have no zstd. */
export const LAYER_MEDIA = { gzip: "application/vnd.oci.image.layer.v1.tar+gzip", zstd: "application/vnd.oci.image.layer.v1.tar+zstd" } as const;
export const RELEASE_MEDIA = "application/vnd.typelith.release.v1+json";

/** A layer in release.json, and the hash of the tar in it. */
export interface LayerRef { readonly mediaType: string; readonly digest: string; readonly size: number; readonly unpacked: string }
/** The manifest.json that the driver reads in the directory of a target. A shard with a `layer` is not in the component `runtime`. */
export interface Runtime {
  readonly target: string;
  readonly shards: Record<string, { readonly path: string; readonly sha256: string; readonly size: number; readonly layer?: LayerRef }>;
}
/** release.json */
export interface Release {
  readonly version: string;
  readonly source: { readonly repo: string; readonly commit: string };
  readonly llvm: LlvmSource;
  readonly components: readonly (LayerRef & { readonly name: string })[];
  readonly runtime: Runtime;
}

export interface SourceIO {
  platform: string;
  arch: string;
  read(path: string): Uint8Array;
  digest(bytes: Uint8Array): string;
  decompress(bytes: Uint8Array): Uint8Array;
  gunzip(bytes: Uint8Array): Uint8Array;
}
export interface Remote { kind: string; url: string }
interface Descriptor {
  readonly mediaType?: string;
  readonly digest: string;
  readonly size: number;
  readonly platform?: { os: string; architecture: string };
}
export interface Member { readonly data: Uint8Array; readonly executable: boolean }

export function unpack(tar: Uint8Array): Map<string, Uint8Array> {
  return new Map([...unpackMembers(tar)].map(([key, member]) => [key, member.data]));
}

/** ustar members with their mode's execute bits (header offset 100): the archive, not the member's name, says what runs. */
export function unpackMembers(tar: Uint8Array): Map<string, Member> {
  const files = new Map<string, Member>();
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

/** The platform of an OCI manifest for a target. */
export function platformOf(triple: string): { os: string; architecture: string } {
  const { os, arch } = objectTarget(triple);
  return { os: os === "macos" ? "darwin" : manifestOS(os), architecture: arch === "x64" ? "amd64" : arch ?? "" };
}

/** Reads releases from a registry, a directory over HTTPS, or the tar `bundle`. */
export function open(io: SourceIO, config: Remote | undefined, bundle?: string) {
  const offline = bundle ? unpack(io.read(bundle)) : undefined;
  const registry = client();
  const oci = !offline && config?.kind === "oci";
  if (!offline && !["https", "oci"].includes(config?.kind ?? "")) throw Error("Configure a toolchain source");
  const decoder = new TextDecoder();
  async function get(name: string): Promise<Uint8Array> {
    if (offline) {
      const bytes = offline.get(name);
      if (!bytes) throw Error("Missing bundle member " + name);
      return bytes;
    }
    return await registry.download(config!.url.replace(/\/$/, "") + "/" + name);
  }
  async function blob(d: { readonly digest: string; readonly size: number }, manifest = false): Promise<Uint8Array> {
    if (!/^sha256:[a-f0-9]{64}$/.test(d.digest)) throw Error("Invalid digest " + d.digest);
    const path = oci ? (manifest ? "manifests/" : "blobs/") + d.digest : "blobs/sha256/" + d.digest.slice(7);
    const bytes = await get(path);
    if (bytes.length !== d.size || "sha256:" + io.digest(bytes) !== d.digest) throw Error("digest or length mismatch " + d.digest);
    return bytes;
  }
  return {
    /** The release of `version` for `target`, and its release.json as it is. `pin`: `sha256:…` of the version's index, the one file that is
     * otherwise read by name. */
    async release(version: string, target: string, pin?: string): Promise<{ release: Release; text: Uint8Array }> {
      const listed = await get(oci ? "manifests/" + version : "index.json");
      if (pin !== undefined && pin !== "sha256:" + io.digest(listed)) throw Error("The index of " + version + " is not " + pin);
      const index = decodePacket(decoder.decode(listed)) as { manifests: Descriptor[] };
      const { os, architecture } = platformOf(target);
      const found = index.manifests.filter(m => m.platform?.os === os && m.platform?.architecture === architecture);
      if (found.length !== 1) throw Error("No toolchain " + version + " for " + target);
      const manifest = decodePacket(decoder.decode(await blob(found[0]!, true))) as { config: Descriptor };
      if (manifest.config.mediaType !== RELEASE_MEDIA) throw Error("Unsupported toolchain release " + (manifest.config.mediaType ?? ""));
      const text = await blob(manifest.config), release = decodePacket(decoder.decode(text)) as Release;
      if (release.runtime.target !== target) throw Error("The runtime of toolchain " + version + " is for " + release.runtime.target + ", not " + target);
      return { release, text };
    },
    /** Fetches a layer, checks both hashes, and only then reads the tar. */
    async layer(layer: LayerRef): Promise<Map<string, Member>> {
      if (layer.mediaType !== LAYER_MEDIA.gzip && layer.mediaType !== LAYER_MEDIA.zstd) throw Error("Unsupported layer " + layer.mediaType);
      const bytes = await blob(layer), tar = layer.mediaType === LAYER_MEDIA.gzip ? io.gunzip(bytes) : io.decompress(bytes);
      if ("sha256:" + io.digest(tar) !== layer.unpacked) throw Error("digest mismatch of the unpacked " + layer.digest);
      return unpackMembers(tar);
    },
  };
}
