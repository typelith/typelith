import { WindowMotionRegistry } from "../resources/motion-state.js";
import type { ValueBackend } from "../../motion/values.js";

export const backend: ValueBackend | null = null;

const state = new WindowMotionRegistry();
export function motionState(): WindowMotionRegistry { return state; }

/** Web animations cannot consume native keyframe IDs. */
export const keyframes: typeof import("../../motion/keyframes.js").keyframes = () => {
  throw new Error("Web animationName cannot consume native keyframe IDs; use motion components");
};
