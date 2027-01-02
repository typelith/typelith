// Java Closeable / Cursor lifetime helpers: invoke Java `close_()` before releasing the JNI handle, never masking body errors.
import { PlatformError } from "@typelith/bindgen-runtime/transport";

interface SyncCloseable { close_(): void; close(): void; [Symbol.dispose](): void }
interface AsyncCloseable { close_(): Promise<void> | void; close(): void; [Symbol.dispose](): void }
interface RowCursor extends SyncCloseable { moveToFirst(): boolean; moveToNext(): boolean }
interface ColumnCursor { getColumnIndex(name: string): number; isNull(index: number): boolean }

/** Runs `fn` with a Java `Closeable`, calling `close_()` before releasing its JNI handle without masking a body error. */
export function withCloseable<C extends SyncCloseable, T>(resource: C, fn: (r: C) => T): T {
  using _r = resource;
  let failed = false;
  try { return fn(resource); }
  catch (e) { failed = true; throw e; }
  finally {
    if (failed) { try { resource.close_(); } catch {} } else resource.close_();
  }
}

/** Async variant of `withCloseable` for `--pool` streams and closeables whose `close_()` returns a Promise. */
export async function withCloseableAsync<C extends AsyncCloseable, T>(resource: C, fn: (r: C) => Promise<T>): Promise<T> {
  using _r = resource;
  let failed = false;
  try { return await fn(resource); }
  catch (e) { failed = true; throw e; }
  finally {
    if (failed) { try { await resource.close_(); } catch {} } else await resource.close_();
  }
}

/** Runs `read` on a non-null Cursor (or calls `onNull` / returns `undefined` if null), closing both Cursor and JNI handle. */
export function withCursor<C extends SyncCloseable, T>(cursor: C | null, read: (c: C) => T): T | undefined;
export function withCursor<C extends SyncCloseable, T>(cursor: C | null, read: (c: C) => T, onNull: () => never): T;
export function withCursor<C extends SyncCloseable, T>(cursor: C | null, read: (c: C) => T, onNull?: () => never): T | undefined {
  if (cursor === null) return onNull === undefined ? undefined : onNull();
  return withCloseable(cursor, read);
}

/** Reads every row of `cursor`, closing both Java Cursor and JNI handle; throws INTERNAL with `missingMessage` if null. */
export function cursorRows<C extends RowCursor, T>(cursor: C | null, read: (c: C) => T, missingMessage: string): T[] {
  return withCursor(cursor, c => {
    const out: T[] = [];
    for (let more = c.moveToFirst(); more; more = c.moveToNext()) out.push(read(c));
    return out;
  }, () => { throw new PlatformError("INTERNAL", missingMessage); });
}

// By the place in the projection of the query where the provider is the system and keeps to it; by name where an application answers, which may not.
export function cursorString(c: ColumnCursor & { getString(index: number): string | null }, column: string | number): string | null {
  const i = typeof column === "number" ? column : c.getColumnIndex(column);
  return i >= 0 && !c.isNull(i) ? c.getString(i) : null;
}

export function cursorLong(c: ColumnCursor & { getLong(index: number): bigint }, column: string | number): bigint | null {
  const i = typeof column === "number" ? column : c.getColumnIndex(column);
  return i >= 0 && !c.isNull(i) ? c.getLong(i) : null;
}
