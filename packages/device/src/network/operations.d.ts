import type { Feed } from "@lapisui/capability-types";
import type { NetworkStatus } from "./contract.ts";

export declare function networkStatus(): Promise<NetworkStatus>;
export declare function watchNetwork(): Feed<NetworkStatus>;
/**
 * The network that the system uses by default, now and whenever it is another one: a name to compare within this run, or null while there
 * is none. Also from one Wi-Fi to another, of which `watchNetwork` need not tell. A program whose connections are to go on moves them then.
 * Windows and browsers do not tell networks apart that have the same status.
 */
export declare function watchDefaultNetwork(): Feed<string | null>;
