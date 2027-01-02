export function hostTriple(platform: string, arch: string): string | undefined {
  return platform === "darwin" && arch === "arm64" ? "aarch64-apple-darwin"
    : platform === "linux" && arch === "x64" ? "x86_64-unknown-linux-gnu"
    : platform === "linux" && arch === "arm64" ? "aarch64-unknown-linux-gnu"
    : platform === "win32" && arch === "x64" ? "x86_64-pc-windows-msvc" : undefined;
}

export function rustTriple(platform: string, arch: string): string {
  const t = hostTriple(platform, arch);
  if (t === undefined) throw new Error(`no lith target for ${platform}-${arch}`);
  return t;
}

/** The oldest macOS that the toolchain and its programs run on (docs/platforms/overview.md). */
export const MACOS_MINIMUM = "14.0";
export const IOS_MINIMUM = "17.0";
/** For clang on a Mac: without it an object or a program needs the macOS of the machine that built it. It is no -target, by which clang
 * would look for the configuration file and the SDK of another triple. */
export const MACOS_MINIMUM_FLAG = "-mmacosx-version-min=" + MACOS_MINIMUM;

// Reserve exactly these conditions. Other custom conditions belong to the project.
const targetConditions = {
  android: ["lith-android"], ios: ["lith-ios", "lith-darwin"], macos: ["lith-macos", "lith-darwin"],
  linux: ["lith-linux"], windows: ["lith-windows"],
};
export type TargetOs = keyof typeof targetConditions;

export function tripleOs(triple: string): TargetOs | undefined {
  if (/^(aarch64|x86_64)-unknown-linux-(gnu|musl)$/.test(triple)) return "linux";
  if (/^(aarch64|x86_64|i686)-pc-windows-(msvc|gnu|gnullvm)$/.test(triple)) return "windows";
  if (/^(aarch64|x86_64)-apple-darwin$/.test(triple)) return "macos";
  if (/^(aarch64|x86_64)-apple-ios(-sim)?$/.test(triple)) return "ios";
  if (/^(aarch64|x86_64|i686)-linux-android$/.test(triple) || triple === "armv7-linux-androideabi") return "android";
  return undefined;
}

export function platformConditions(os: TargetOs | undefined, conditions: readonly string[]): string[] {
  const reserved = new Set(Object.values(targetConditions).flat());
  return [...new Set(["lith", ...(os ? targetConditions[os] : []), ...conditions.filter(c => !reserved.has(c))])];
}

/** Serializable target facts. Only Embedded32 currently uses binary32 for ordinary numbers. */
export type TargetFacts =
  | { readonly pointerWidth: 32; readonly precision: 24 }
  | { readonly pointerWidth: 64; readonly precision: 53 };

export function targetFacts(pointerWidth: 32 | 64 = 64): TargetFacts {
  if (pointerWidth === 32) return { pointerWidth, precision: 24 };
  if (pointerWidth === 64) return { pointerWidth, precision: 53 };
  throw new Error("unsupported target pointer width");
}
