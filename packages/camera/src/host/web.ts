import { WebPreview } from "./preview.js";
import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";

export const permission: typeof Contract.permission = {
  async get() {
    if (!globalThis.navigator?.permissions?.query) unsupported();
    try { return (await navigator.permissions.query({ name: "camera" })).state; }
    catch (error) { throw webError(error); }
  },
  async request() {
    if (!globalThis.navigator?.mediaDevices?.getUserMedia) unsupported();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stream.getTracks().forEach(track => track.stop());
      return "granted";
    } catch (error) {
      if (error instanceof Error && (error.name === "NotAllowedError" || error.name === "SecurityError")) return "denied";
      throw webError(error);
    }
  },
};

export async function open(options?: { facing?: "user" | "environment" }): Promise<Contract.CameraSession> {
  if (!globalThis.navigator?.mediaDevices?.getUserMedia || !globalThis.document) unsupported();
  const video = document.createElement("video");
  video.muted = video.playsInline = true;
  const stream = await navigator.mediaDevices.getUserMedia({
    video: options?.facing ? { facingMode: options.facing } : true, audio: false,
  }).catch(e => { throw webError(e); });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    stream.getTracks().forEach(track => track.stop());
    video.srcObject = null;
  }
  try {
    video.srcObject = stream;
    await video.play();
  } catch (error) { await close(); throw webError(error); }
  return {
    preview: new WebPreview(video),
    close, [Symbol.asyncDispose]: close,
    async capture() {
      if (closed || video.srcObject !== stream || !video.videoWidth) throw new PlatformError("HARDWARE_UNAVAILABLE");
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      try {
        const ctx = canvas.getContext("2d") ?? unsupported();
        ctx.drawImage(video, 0, 0);
        const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
        if (!image) throw new PlatformError("INTERNAL");
        return {
          name: "photo.png", mimeType: image.type, size: image.size, replay: "reopen",
          async openStream(opts) { opts?.signal?.throwIfAborted(); return image.stream(); },
        };
      } catch (error) { throw webError(error); }
    },
  };
}

permission satisfies typeof Contract.permission;
open satisfies typeof Contract.open;
