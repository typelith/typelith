import type { Feed, Lease, OwnedSource, Source, UserAction } from "@lapisui/capability-types";

export interface AppInfo {
  id: string | null;
  packaging: "bundle" | "apk" | "msix" | "sandbox" | "bare" | "web";
}
export interface AppDirs { data: string; cache: string; temp: string }
export type OpenedFile = OwnedSource & Lease;
/** One launch of the application, at startup or while already running.
 *  `args` are untrusted, like a deep link: any program of the machine (on Android, any application, through the `lith.args` /
 *  `lith.arg` extras of its Activity) can start this one with arguments of its choosing.
 *  `files`: each delivered file belongs to the reader (close it when done); files of undelivered launches are released when the program exits.
 *  `text`: on Android, what was shared as text, alone or with files; undefined when there was none, and always on other platforms.
 *  `userAction`: pass to `win.activate(launch.userAction)` to bring a window to the front. */
export interface Launch {
  readonly args: readonly string[];
  readonly urls: readonly string[];
  readonly files: readonly OpenedFile[];
  readonly text?: string;
  readonly userAction?: UserAction;
}
export interface Locale {
  language: string;
  timeZone: string;
  hour24: boolean;
  measurementSystem: "metric" | "us" | "uk" | null;
}
export interface Autostart {
  get(): Promise<boolean>;
  set(on: boolean, opts?: { args?: readonly string[] }): Promise<void>;
}

/** A single-reader feed of launches. What started the program is the first launch whenever it carried something: command-line
 *  arguments on Linux, macOS and Windows; Apple Events on macOS; a VIEW/SEND intent or `lith.args`/`lith.arg` extras on Android;
 *  a PWA `launchQueue` entry on the Web (UNSUPPORTED_OS when `window.launchQueue` is absent). A bare start with no arguments or
 *  incoming item emits nothing. Later launches while already running arrive through `singleInstance()` (and Apple Events on macOS,
 *  or `onNewIntent` on Android — where other apps offer this one as a share target only for `shareTypes` in lapis.app.json).
 *  Launches that arrive while nobody reads are buffered in memory; closing the feed leaves unread launches for the next reader.
 *  Opening a second feed while one is open rejects at its first read with SYSTEM_POLICY. */
export declare function launches(opts?: { signal?: AbortSignal }): Feed<Launch>;
/** Acquires the single-instance lock for this application (and optional scope on Linux, macOS and Windows). Returns a Lease while
 *  this process is primary, or `null` when another instance is already running — after forwarding `args` (and on Linux and macOS,
 *  any links and files resolved from them) to the primary's `launches()`. */
export declare function singleInstance(opts?: { args?: readonly string[]; scope?: string }): Promise<Lease | null>;
export declare function info(): Promise<AppInfo>;
/** Application directories. Rejects with UNSUPPORTED_OS in a browser. */
export declare function dirs(): Promise<AppDirs>;
/** Hands an absolute URL to the application registered for its scheme; false when there is none. URLs of files, of code (`javascript:`, `data:`) and
 *  of components (`content:`, `intent:`) are UNSUPPORTED_OPTION on every platform, as is what is no URL. Own schemes of other applications open: check
 *  a URL that comes from someone else before passing it on. */
export declare function openUrl(url: string): Promise<boolean>;
/** Opens this application's system settings page. Rejects with UNSUPPORTED_OS where there is none (Linux, macOS, Windows, Web). */
export declare function openSettings(): Promise<void>;
export declare function revealFile(pathOrFile: string | Source): Promise<void>;
export declare function setBadge(count: number | null): Promise<void>;
export declare function locale(): Promise<Locale>;
/** Like setInterval, it keeps the program running from the first read until it is closed. */
export declare function watchLocale(opts?: { signal?: AbortSignal }): Feed<Locale>;
/** Login/startup item control. `set(true)` rejects with SYSTEM_POLICY where the user turned it off in the system, and leaves it off. Rejects with UNSUPPORTED_OS where autostart is unsupported (Android, Web, macOS outside a bundle). */
export declare const autostart: Autostart;

export declare function requestReview(): Promise<void>;
export declare function alert(message: string): Promise<void>;
export declare function confirm(message: string): Promise<boolean>;

/** One third-party component of this program and the text of its license, with the copyright notices. */
export interface License { readonly name: string; readonly version: string; readonly text: string }
/** What an "about" page has to show: the third-party components that are in this program, and no others. For a browser the Vite
 *  plugin of lapis-compiler writes the list when it builds; a development server has none (BUNDLE_REQUIRED). */
export declare function licenses(): Promise<License[]>;
