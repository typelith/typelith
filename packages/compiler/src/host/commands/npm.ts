// What `lith init` asks npm: which version of our packages fits this toolchain. A published package names the oldest toolchain it can be
// compiled with (`engines.lith`), so an older toolchain gets older packages, and a newer one the newest.
import { compareVersions, neededToolchain } from "../../util/version.ts";
import { decodePacket } from "../cdp.ts";

const REGISTRY = "https://registry.npmjs.org";

/** The versions of `name` that `toolchain` can compile. Throws when npm cannot be asked. */
async function fitting(name: string, toolchain: string, registry: string): Promise<string[]> {
  const response = await fetch(registry.replace(/\/$/, "") + "/" + name.replace("/", "%2f"), {
    headers: { accept: "application/vnd.npm.install-v1+json" }, signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw Error("HTTP " + response.status);
  const versions: Record<string, { engines?: unknown }> = (decodePacket(await response.text()) as { versions?: Record<string, { engines?: unknown }> }).versions ?? {};
  return Object.keys(versions).filter(version => {
    const needed = neededToolchain(versions[version]!.engines);
    // the empty version that holds a name needs nothing and is none
    return needed !== undefined && (compareVersions(needed, toolchain) ?? 0) <= 0;
  });
}

/** The newest version that all of `names` have and `toolchain` can compile: they are published one after the other and need each other in
 * one version. Undefined when there is none; throws when npm cannot be asked. */
export async function fittingVersion(names: readonly string[], toolchain: string, registry: string = REGISTRY): Promise<string | undefined> {
  const lists = await Promise.all(names.map(name => fitting(name, toolchain, registry)));
  return lists.reduce((all, list) => all.filter(version => list.includes(version))).sort((a, b) => compareVersions(b, a) ?? 0)[0];
}
