import type { Feed } from "@lapisui/capability-types";
import type { PowerStatus, WakeLock } from "./contract.ts";

export declare function powerStatus(): Promise<PowerStatus>;
export declare function watchPower(): Feed<PowerStatus>;
export declare function keepAwake(opts?: { signal?: AbortSignal }): Promise<WakeLock>;
