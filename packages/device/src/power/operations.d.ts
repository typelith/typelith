import type { Feed } from "@lapisui/capability-types";
import type { PowerStatus, WakeLock } from "./contract.ts";

export declare function status(): Promise<PowerStatus>;
export declare function watch(opts?: { signal?: AbortSignal }): Feed<PowerStatus>;
export declare function keepAwake(opts?: { signal?: AbortSignal }): Promise<WakeLock>;
