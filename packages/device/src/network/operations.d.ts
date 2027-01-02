import type { Feed } from "@lapisui/capability-types";
import type { NetworkStatus } from "./contract.ts";

export declare function status(): Promise<NetworkStatus>;
export declare function watch(opts?: { signal?: AbortSignal }): Feed<NetworkStatus>;
/**
 * The network that the system uses by default, now and whenever it is another one: a name to compare within this run, or null while there
 * is none. Also from one Wi-Fi to another, of which `watch` need not tell. A program whose connections are to go on moves them then.
 * Windows and browsers do not tell networks apart that have the same status.
 */
export declare function watchDefault(opts?: { signal?: AbortSignal }): Feed<string | null>;
