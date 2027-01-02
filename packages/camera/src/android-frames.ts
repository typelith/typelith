// Both producers use this shard. This entry has no Camera2 bindings or CAMERA permission.
import { jni } from "lith:ffi";
import { installCamera } from "lith:native:camera";

const LapisFrames = jni.find("lith.lapis.LapisFrames");
const createFrameSlot = LapisFrames.staticMethod("createSlot", { arguments: [], return: "int" });
const releaseFrameSlot = LapisFrames.staticMethod("releaseSlot", { arguments: ["int"], return: "void" });

export function installFrames(): boolean { return installCamera(); }
export function createSlot(): number { return createFrameSlot(); }
export function releaseSlot(slot: number): void { releaseFrameSlot(slot); }
