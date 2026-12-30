import { ensurePermissions } from "@typelith/bindgen-android/resources";
// Android: Camera2 through LapisCamera; its frames reach the interface through lith:native:camera.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Bytes, type OwnedSource, type PlatformErrorCode } from "@lapisui/capability-types";
import { LapisCamera, LapisHost } from "../gen/android.gen.js";
import { installFrames } from "../android-frames.js";
import { applicationContext } from "./android-bridge.js";

const CAMERA_PERM = "android.permission.CAMERA";
const PERMISSION_GRANTED = 0;

export function toError(code: string | undefined, message: string | undefined): PlatformError {
  const c: PlatformErrorCode = code === "PERMISSION_DENIED" || code === "HARDWARE_UNAVAILABLE" || code === "UNSUPPORTED_OS"
    || code === "UNSUPPORTED_OPTION" ? code : "INTERNAL";
  return new PlatformError(c, message ?? code);
}

class JpegSource implements OwnedSource {
  readonly name = "capture.jpg";
  readonly mimeType = "image/jpeg";
  readonly size: number;
  readonly replay = "reopen" as const;
  readonly #bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.size = bytes.byteLength;
  }

  async openStream(opts?: { signal?: AbortSignal }): Promise<ReadableStream<Bytes>> {
    opts?.signal?.throwIfAborted();
    const data = this.#bytes;
    return new ReadableStream<Bytes>({
      start(controller) {
        controller.enqueue(new Uint8Array(data));
        controller.close();
      },
    });
  }
}

/** The number LapisCamera knows a session by, for the scanner; 0 once it is closed. */
export function sessionId(session: Contract.CameraSession): number {
  if (!(session instanceof AndroidCameraSession)) throw new TypeError("Expected a session of @lapisui/camera");
  return session.id;
}

class AndroidCameraSession implements Contract.CameraSession {
  #id: number;
  get id(): number { return this.#id; }

  constructor(id: number) {
    this.#id = id;
  }

  /** The camera sends frames from the first look at this on. */
  get preview(): { kind: "external-texture"; slot: number } {
    const slot = this.#id <= 0 ? 0 : LapisCamera.preview(this.#id);
    if (slot === 0) throw new PlatformError("INTERNAL", "camera session is closed");
    return { kind: "external-texture", slot };
  }

  async capture(): Promise<OwnedSource> {
    if (this.#id <= 0) throw new PlatformError("INTERNAL", "camera session is closed");
    const id = this.#id;
    const bytes = await new Promise<Uint8Array>((resolve, reject) => {
      LapisCamera.capture(id, (jpeg, errCode, errMsg) => {
        if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
        else if (jpeg === undefined || jpeg.byteLength === 0) reject(new PlatformError("INTERNAL", "empty JPEG capture"));
        else resolve(jpeg);
      });
    });
    return new JpegSource(bytes);
  }

  async close(): Promise<void> {
    if (this.#id <= 0) return;
    const id = this.#id;
    this.#id = 0;
    LapisCamera.close_(id);
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const getPermission: typeof Contract.getPermission = async () => {
  const app = applicationContext();
  if (app.checkSelfPermission(CAMERA_PERM) === PERMISSION_GRANTED) return "granted";
  return LapisHost.permissionAsked(CAMERA_PERM) ? "denied" : "prompt";
};

export const open: typeof Contract.open = async (options = {}) => {
  const app = applicationContext();
  await ensurePermissions(app, (names, done) => LapisHost.requestRuntimePermissions(names, done), [CAMERA_PERM], "open the camera");
  if (!installFrames()) throw new PlatformError("INTERNAL", "the camera's natives are missing");
  const facing = options.facing ?? "environment";
  const sessionId = await new Promise<number>((resolve, reject) => {
    LapisCamera.open(app, facing, (id, errCode, errMsg) => {
      if (errCode !== undefined && errCode !== "") reject(toError(errCode, errMsg));
      else if (id <= 0) reject(new PlatformError("HARDWARE_UNAVAILABLE", "failed to open Camera2 session"));
      else resolve(id);
    });
  });
  return new AndroidCameraSession(sessionId);
};
