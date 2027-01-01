import type { Feed, Lease, OwnedSource, Source } from "@lapisui/capability-types";

export interface AppInfo {
  id: string | null;
  packaging: "bundle" | "apk" | "msix" | "sandbox" | "bare" | "web";
}
export interface AppDirs { data: string; cache: string; temp: string }
export interface DeepLink { url: string }
export interface OpenItemSelection extends Lease { readonly files: readonly (OwnedSource & Lease)[] }
/** `text`: on Android, what was shared as text, alone (then there are no files) or with the files; undefined when there was none, and always on the other platforms. */
export interface OpenItems { selection: OpenItemSelection; text?: string; ack(): Promise<void> }
/** The arguments of a later start of a single instance. Untrusted, like a deep link: any program of the machine (on Android, any
 * application, through the `lith.args` / `lith.arg` extras of its Activity) can start this one with arguments of its choosing. */
export interface Activation { args: readonly string[] }
export interface Consumer { consumer: string; signal?: AbortSignal }
export type Instance = ({ isPrimary: true; activations: Feed<Activation> } & Lease) | { isPrimary: false };
export type AutostartStatus = "enabled" | "disabled" | "unsupported";
export interface Locale {
  language: string;
  timeZone: string;
  hour24: boolean;
  measurementSystem: "metric" | "us" | "uk" | null;
}

export declare function info(): Promise<AppInfo>;
export declare function dirs(): Promise<AppDirs | null>;
/** Hands an absolute URL to the application registered for its scheme; false when there is none. URLs of files, of code (`javascript:`, `data:`) and
 * of components (`content:`, `intent:`) are UNSUPPORTED_OPTION on every platform, as is what is no URL. Own schemes of other applications open: check
 * a URL that comes from someone else before passing it on. */
export declare function openUrl(url: string): Promise<boolean>;
/** UNSUPPORTED_OS where there is no per-application settings page: Windows, Linux, macOS and the Web. */
export declare function openSettings(): Promise<"accepted" | "declined">;
export declare function setBadge(count: number | null): Promise<void>;
export declare function revealFile(pathOrFile: string | Source): Promise<void>;
/** Both feeds bring a launch again to a new feed of the same `consumer` until it is acknowledged; `start: "live"` leaves out what came before.
 *  On Linux the links and files of a launch while the program runs arrive only once it has acquired the single instance. */
export declare function deepLinks(opts: Consumer & { start?: "pending" | "live" }): Feed<DeepLink & { ack(): Promise<void> }>;
/** On Android other applications offer this one as a share target only for the `shareTypes` of lapis.app.json (`["image/*"]`). */
export declare function openItems(opts: Consumer): Feed<OpenItems>;
/** On Linux, macOS and Windows a scope gives the application an independent instance per resource. */
export declare function acquireSingleInstance(opts?: { args?: readonly string[]; scope?: string }): Promise<Instance>;
export declare function autostartStatus(): Promise<AutostartStatus>;
export declare function setAutostart(enabled: boolean, opts?: { args?: readonly string[] }): Promise<AutostartStatus>;

export declare function requestReview(): Promise<void>;
export declare function locale(): Promise<Locale>;
/** Like setInterval, it keeps the program running from the first read until it is closed. */
export declare function watchLocale(opts?: { signal?: AbortSignal }): Feed<Locale>;
export declare function beginCompletion(name: string): Promise<Lease>;
export declare function alert(message: string): Promise<void>;
export declare function confirm(message: string): Promise<boolean>;

/** One third-party component of this program and the text of its license, with the copyright notices. */
export interface License { readonly name: string; readonly version: string; readonly text: string }
/** What an "about" page has to show: the third-party components that are in this program, and no others. For a browser the Vite
 * plugin of lapis-compiler writes the list when it builds; a development server has none (BUNDLE_REQUIRED). */
export declare function licenses(): Promise<License[]>;
