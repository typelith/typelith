import type { Element } from "@lapisui/core";
import type { CameraSession } from "./contract.d.ts";

// Apart from contract.d.ts: a program without an interface uses the camera without `@lapisui/core`.
/** Fills `element` with the live picture, cropped to its shape, under its children. The result ends that; call it before the element goes. */
export declare function showPreview(session: CameraSession, element: Element): () => void;
