import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { Voice, Utterance } from "./contract.d.ts";
export { PlatformError, type Lease } from "@lapisui/capability-types";
export const voices: typeof Contract.voices = host.voices;
export const speak: typeof Contract.speak = host.speak;
