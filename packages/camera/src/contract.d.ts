import type { Feed, Lease, OwnedSource, Permission } from "@lapisui/capability-types";

// Implemented on Android, macOS and the Web. iOS and Windows reject with NOT_IMPLEMENTED.
// Linux has permission only. Use show from @lapisui/camera/preview to display
// the live image. Native frames go directly to an external texture.
export interface CameraSession extends Lease {
  readonly preview: { readonly kind: "external-texture" | "web" };
  capture(): Promise<OwnedSource>;
}
export declare const permission: Permission;
/**
 * Asks for permission if needed. PERMISSION_DENIED means the user declined or the system no longer asks.
 * On macOS, a missing NSCameraUsageDescription gives BUNDLE_REQUIRED. Interruption or disconnection ends
 * the session with HARDWARE_UNAVAILABLE. Android releases the camera in the background or while the screen
 * is locked, and resumes when the user returns. Close the session when its page goes.
 * A device without the requested facing gives the camera it has. Linux rejects facing with UNSUPPORTED_OPTION.
 */
export declare function open(options?: { facing?: "user" | "environment" }): Promise<CameraSession>;

/** `value` comes from whoever made the code: check it before use, and do not log it. */
export interface Barcode { format: string; value: string }
/**
 * Reads the codes the camera sees; on Android QR codes only (`qr_code`). It looks only while the feed's reader waits: leaving the loop after the first code,
 * aborting `signal`, or closing the feed stops it. It ends when the session is closed.
 */
export declare function scan(session: CameraSession, options?: { formats?: readonly string[]; signal?: AbortSignal }): Feed<Barcode>;
