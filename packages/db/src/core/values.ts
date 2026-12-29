// Values crossing the core / driver boundary.

/** SQL dialects the core knows how to talk to. */
export type Dialect = "sqlite" | "pg" | "mysql";

/** A parameter value. int64 parameters take `number` or `bigint`; `Date` and `boolean` are converted by the driver. */
export type Value = null | number | bigint | string | boolean | Uint8Array | Date;

/**
 * One cell as a driver hands it to the core. Integers may come as `number` or `bigint` (64-bit values outside the safe
 * range must come as `bigint`); dates come as text (ISO 8601) or as milliseconds since the epoch.
 */
export type Cell = null | number | bigint | string | boolean | Uint8Array;

/** Options every database method takes. */
export interface CallOptions {
  readonly signal?: AbortSignal | undefined;
}

/** What a write reports. */
export interface ExecResult {
  readonly rowsAffected: number;
  readonly lastInsertId: number | bigint | null;
}
