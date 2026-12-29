// presentAddEventDialog: Android. /full: Android and macOS. iOS, Windows and the dialog on macOS reject with NOT_IMPLEMENTED.
// Linux (no system calendar) and the Web reject with UNSUPPORTED_OS.
/** Times are Unix milliseconds. */
export interface EventData {
  readonly title: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly location?: string;
}
export type DialogResult = "saved" | "cancelled" | "handed-off";
/** No calendar read grant. Android ACTION_INSERT cannot confirm a save.
 * Use the permission-free editor on iOS 17+ only. */
export declare function presentAddEventDialog(event: EventData): Promise<DialogResult>;

// /full only
/** Write-only access does not authorize queries, nor on Android createEvent and updateEvent, which begin with one: they reject with PERMISSION_DENIED.
 * Then ask for full access with requestPermission(), or let the user add the event with presentAddEventDialog(), which needs no permission. */
export type CalendarPermission = "prompt" | "denied" | "restricted" | "write-only" | "granted";
export interface CalendarEvent extends EventData { readonly id: string }
export declare function getPermission(): Promise<CalendarPermission>;
export declare function requestPermission(): Promise<CalendarPermission>;
/** One entry per occurrence in the range. On Android every occurrence of a recurring event has the same id: deleteEvent removes
 * them all, and updateEvent rejects with UNSUPPORTED_OPTION. */
export declare function listEvents(startMs: number, endMs: number): Promise<readonly CalendarEvent[]>;
export declare function createEvent(event: EventData): Promise<CalendarEvent>;
export declare function updateEvent(id: string, event: EventData): Promise<void>;
export declare function deleteEvent(id: string): Promise<void>;
