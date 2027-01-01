import { MacCamera } from "lith:native:camera";
import { PlatformError, type OwnedSource } from "@lapisui/capability-types";
import { $readVoid, $unwrap } from "@typelith/bindgen-runtime";
import { readBytes, type Read } from "@typelith/bindgen-runtime/bincode-le";
import type { CameraSession } from "../contract.d.ts";
import { JpegSource } from "./jpeg.js";

export async function result<T>(reply: Promise<Uint8Array>, read: Read<T>): Promise<T> {
  try { return $unwrap({ bytes: await reply, attachments: [] }, read); }
  catch (e) { throw e instanceof PlatformError ? e : new PlatformError("INTERNAL", e); }
}

export class MacSession implements CameraSession {
  readonly preview = { kind: "external-texture" } as const;
  readonly camera: MacCamera;
  closing: Promise<void> | undefined;
  reading = false;

  constructor(camera: MacCamera) { this.camera = camera; }

  static from(session: CameraSession): MacSession {
    if (!(session instanceof MacSession) || session.closing) throw new PlatformError("INTERNAL", "camera session is closed");
    if (session.camera.failed()) throw new PlatformError("HARDWARE_UNAVAILABLE");
    return session;
  }

  async capture(): Promise<OwnedSource> {
    const bytes = await result(MacCamera.capture(MacSession.from(this).camera), readBytes);
    if (bytes.byteLength === 0) throw new PlatformError("INTERNAL", "empty JPEG capture");
    return new JpegSource(bytes);
  }

  close(): Promise<void> {
    return this.closing ??= result(MacCamera.close(this.camera), $readVoid);
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}
