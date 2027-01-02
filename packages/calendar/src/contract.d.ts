// addEvent: Android. /full: Android and macOS. iOS, Windows and addEvent on macOS reject with NOT_IMPLEMENTED.
// Linux (no system calendar) and the Web reject with UNSUPPORTED_OS.
import type { Permission } from "@lapisui/capability-types";

/** Times are Unix milliseconds. */
export interface EventData {
  readonly title: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly location?: string;
}
/** No calendar read grant. Android ACTION_INSERT cannot confirm a save.
 * Use the permission-free editor on iOS 17+ only. */
export declare function addEvent(event: EventData): Promise<"saved" | "handed-off" | null>;

// /full only
/** Write-only access does not authorize queries, nor on Android create and update, which begin with one: they reject with PERMISSION_DENIED.
 * Then ask for full access with permission.request(), or let the user add the event with addEvent(), which needs no permission. */
export type CalendarPermission = "prompt" | "denied" | "restricted" | "write-only" | "granted";
export interface CalendarEvent extends EventData { readonly id: string }
export declare const permission: Permission<CalendarPermission>;
/** One entry per occurrence in the range. On Android every occurrence of a recurring event has the same id: remove deletes
 * them all, and update rejects with UNSUPPORTED_OPTION. */
export declare function list(startMs: number, endMs: number): Promise<readonly CalendarEvent[]>;
export declare function create(event: EventData): Promise<CalendarEvent>;
export declare function update(id: string, event: EventData): Promise<void>;
export declare function remove(id: string): Promise<void>;
