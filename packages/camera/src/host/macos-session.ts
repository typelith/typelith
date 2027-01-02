import { MacCamera } from "lith:native:camera";
import { PlatformError, type OwnedSource } from "@lapisui/capability-types";
import type { CameraSession } from "../contract.d.ts";
import { JpegSource } from "./jpeg.js";
import { done, result } from "./macos-reply.js";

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
    const bytes = await result(MacCamera.capture(MacSession.from(this).camera), ([jpeg]) => jpeg);
    if (!bytes?.byteLength) throw new PlatformError("INTERNAL", "empty JPEG capture");
    return new JpegSource(bytes);
  }

  close(): Promise<void> {
    return this.closing ??= done(MacCamera.close(this.camera));
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}
