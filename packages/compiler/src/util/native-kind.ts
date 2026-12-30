/** What a generated module needs from the foreground: lith-native.json row `kind` (`--kind`); a row without one may run headless. */
export const NATIVE_KINDS = ["foreground", "ui", "gpu"] as const;
export type NativeKind = (typeof NATIVE_KINDS)[number];
