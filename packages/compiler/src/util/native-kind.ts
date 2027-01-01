/** A module without a foreground kind can run headless. */
export const NATIVE_KINDS = ["foreground", "ui", "gpu"] as const;
export type NativeKind = (typeof NATIVE_KINDS)[number];
