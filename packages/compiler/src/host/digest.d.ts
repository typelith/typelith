// Host seam #digest (imports of package.json): SHA-256 / SHA-1 digests. The native host maps it to `lith:crypto` (ring), the Node host to
// `node:crypto`; both compute the same standard digest, byte for byte (callers: cache keys in hir/shared/hash.ts, pinterface IIDs in bindgen/windows/winrt-iid.ts).
/** SHA-256 of `data` as 64 lowercase hex digits. */
export function sha256Hex(data: Uint8Array): string;
/** SHA-1 of `data` (20 bytes; WinRT name-based UUID v5, not for security). */
export function sha1(data: Uint8Array): Uint8Array;
