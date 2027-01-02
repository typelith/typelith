// Host seam #digest (imports of package.json): SHA-256 digests. The native host maps it to `lith:crypto` (ring), the Node host to
// `node:crypto`; both compute the same standard digest, byte for byte (callers: cache keys in hir/shared/hash.ts).
/** SHA-256 of `data` as 64 lowercase hex digits. */
export function sha256Hex(data: Uint8Array): string;
