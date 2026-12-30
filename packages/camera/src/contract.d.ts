import type { Feed, Lease, OwnedSource } from "@lapisui/capability-types";

// Implemented on Android and the Web. iOS, macOS and Windows reject with NOT_IMPLEMENTED. Linux has getPermission only (it asks no
// question); open, preview and scan are NOT_IMPLEMENTED there.
// Show the preview with `showPreview` of `@lapisui/camera/preview`. A native one is an external texture of the interface, whose frames
// do not pass through JS; the web one is the live video element.
export interface CameraSession extends Lease {
  readonly preview: { kind: "external-texture"; slot: number } | { kind: "web"; element: object };
  capture(): Promise<OwnedSource>;
}
export declare function getPermission(): Promise<"prompt" | "granted" | "denied">;
/**
 * Asks for the permission if need be: `PERMISSION_DENIED` when the user declines, and at once when the system no longer asks. Offer another
 * way then. On Android the camera is released while the application is in the background or the screen is locked, and the session goes on
 * when the user is back. Close it when its page goes.
 */
/** `facing` is a wish: a device without that camera gives the one it has. Linux does not know which way a camera faces and refuses it (`UNSUPPORTED_OPTION`). */
export declare function open(options?: { facing?: "user" | "environment" }): Promise<CameraSession>;

/** `value` comes from whoever made the code: check it before use, and do not log it. */
export interface Barcode { format: string; value: string }
/**
 * Reads the codes the camera sees; on Android QR codes only (`qr_code`). It looks only while the feed's reader waits: leaving the loop after the first code,
 * or closing the feed, stops it. It ends when the session is closed.
 */
export declare function scan(session: CameraSession, formats?: readonly string[]): Promise<Feed<Barcode>>;
