import type { Feed, Lease, Permission, Source, UserAction } from "@lapisui/capability-types";

// iOS rejects with NOT_IMPLEMENTED. Limits that no error reports:
// - Android 15 and later put several notices of an application into one group. A click on the group opens the application, and no
//   interaction says so.
// - Windows: createChannel does nothing, and channelId is ignored.
// - Linux: cancel and replacing by id reach only notices that this run of the program showed. An "indeterminate" progress draws no
//   bar, and a button with replyPlaceholder is a plain button (reply is null).
// - Linux: GNOME lets a click raise the window only of an installed program: one with a .desktop file that has the name of the program's
//   file, or that name as its StartupWMClass. The window of another program asks for attention instead.
// - macOS: activateWindow: false has no effect.
export type NotificationPermission = "prompt" | "granted" | "denied" | "restricted";
export interface Channel { id: string; name: string; importance: "low" | "default" | "high" }
export interface Notice {
  /** Windows: at most 124 characters, UNSUPPORTED_OPTION. */
  id: string;
  title: string;
  /** Android shows one line of it in the banner and while the notice is folded, and the buttons can be pressed in both. Unfolded it shows about
   * 10 lines; the rest is cut off without a mark. Other makers' versions of the system were not measured. So a pressed button does not mean that
   * the text was read: let the notice open the application for anything the user has to read before agreeing. */
  body?: string;
  /** A PNG. macOS shows the application icon only and refuses another (UNSUPPORTED_OPTION). Android draws only its shape (transparency) in the status bar and beside the notice; without one it shows the system's "information" icon. */
  icon?: Source;
  channelId?: string;
  actions?: readonly {
    id: string;
    title: string;
    replyPlaceholder?: string;
    /** Pressed on a locked device, the button asks for the unlock first; the interaction arrives after it, and never when the user gives up.
     * A device without a screen lock asks nothing. Where canRequireAuthentication() is false the button is left out and the rest of
     * the notice is shown. Together with replyPlaceholder: UNSUPPORTED_OPTION. */
    authenticationRequired?: boolean;
  }[];
  /** Work in progress: neither a tap nor "clear all" removes it, `cancel` does (Android 14 lets the user swipe it away).
   * Windows, macOS and browsers: UNSUPPORTED_OPTION. */
  ongoing?: boolean;
  /** 0 to 1, or a bar that only moves (UNSUPPORTED_OPTION in a browser; any progress is UNSUPPORTED_OPTION on macOS). Showing the notice again updates it without another sound. */
  progress?: number | "indeterminate";
}
// Durable at-least-once delivery including cold starts, where the platform can: Android. Only finish completes the OS callback.
// Windows delivers a click only to a program that is running and subscribed (or has a window) when the notice is shown: call
// interactions() before show(); a click after the program ended is lost. Linux delivers to the running program only. A browser
// page with an active service worker handles `notificationclick` itself.
export interface Interaction {
  deliveryId: string;
  notificationId: string;
  actionId: string | null;
  reply: string | null;
  /** For `Window.prototype.activate` of @lapisui/core, to show the window after a button was pressed. Valid once, for a short time. */
  userAction: UserAction;
  finish(): Promise<void>;
}
export declare const permission: Permission<NotificationPermission>;
export declare function createChannel(channel: Channel): Promise<void>;
/** Replaces the notice shown under the same id. */
export declare function show(notice: Notice): Promise<void>;
/** Takes the notice off the screen; one that is not there is no error. */
export declare function cancel(id: string): Promise<void>;
export interface InteractionOptions {
  /** Default true: a click on the notice itself (not on a button) brings the application's window to the front, also when the application never
   * calls interactions(). False while this feed is open: the application calls activate() itself, or not. Android and browsers
   * open the application on a click whatever this says. */
  activateWindow?: boolean;
  signal?: AbortSignal;
}
/** macOS: one isolate in the process at a time; another gets UNSUPPORTED_OPTION at the first read while the delegate is held. */
export declare function interactions(options?: InteractionOptions): Feed<Interaction>;
/** Whether a button can have `authenticationRequired`: true on Android 12 and later, false on older Android, Windows, Linux, macOS and in a browser.
 * When false, say in the notice that the answer is given in the application. */
export declare function canRequireAuthentication(): Promise<boolean>;

// /alarm: Android and macOS (NOT_IMPLEMENTED on iOS, Windows and Linux, UNSUPPORTED_OS on the Web).
// Android checks SCHEDULE_EXACT_ALARM and re-registers at boot. A sleeping Mac delivers the notice when it wakes.
// A time that has passed is delivered at once.
// schedule rejects with PERMISSION_DENIED while exact alarms or notifications are not allowed: ask for the latter with permission.request().
export declare function available(): Promise<boolean>;
export declare function schedule(notice: Notice, epochMs: number): Promise<void>;

// /foreground: Android only (UNSUPPORTED_OS elsewhere): a foreground service keeps the process and its connections alive while the application is in the background.
// Importing /foreground is what declares the service and its permissions.
export interface ForegroundOptions {
  /** Shown as long as the service runs, whatever `ongoing` says. */
  notification: Notice;
  /** dataSync: Android 15 ends it after 6 hours a day. connectedDevice: work with another device over the network. */
  type: "dataSync" | "connectedDevice";
  /** Title of the button in the notification that stops the service. */
  stopTitle: string;
}
/** app: close(). user: the button, or the application was swiped away. timeout: the time limit of dataSync. system: Android ended it. */
export type ForegroundEnd = "app" | "user" | "timeout" | "system";
export interface ForegroundService extends Lease {
  /** Replaces the notification. Does nothing once the service has ended, which the user can bring about at any time. */
  update(notification: Notice): Promise<void>;
  /** Settles once, when the service has ended; what the application was doing goes on until it stops it itself. */
  readonly ended: Promise<ForegroundEnd>;
}
/** One at a time. Android refuses to start one from the background: SYSTEM_POLICY. */
export declare function start(options: ForegroundOptions): Promise<ForegroundService>;

/** Web only: the subscription of the page's service worker, which also receives the messages. Android, iOS, macOS and Windows reject with
 * NOT_IMPLEMENTED, because nothing there hands a received message to the application yet; Linux has no push service (UNSUPPORTED_OS). */
export interface PushRegistration { provider: "web"; endpoint: string; keys: Record<string, string> }
export declare function register(options?: { applicationServerKey?: Uint8Array }): Promise<PushRegistration>;
export declare function unregister(): Promise<void>;
