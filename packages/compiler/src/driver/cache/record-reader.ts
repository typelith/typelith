import { asSha256Hex, type Sha256Hex } from "../../hir/ids.ts";

// Bound string materialization as well as loops over already decoded fields.
export const MAX_RECORD_FIELDS = 1 << 20;

export function recordCursor(fields: readonly string[]) {
  if (fields.length > MAX_RECORD_FIELDS) throw new Error("too many tier0 fields");
  let at = 0;
  const invalid = (): never => { throw new Error("invalid tier0 record"); };
  const string = (): string => fields[at++] ?? invalid();
  const uint = (): number => {
    const text = string();
    if (!/^(0|[1-9][0-9]*)$/.test(text)) invalid();
    const n = Number(text);
    return Number.isSafeInteger(n) && n <= 0xffffffff ? n : invalid();
  };
  const count = (width: number): number => {
    const n = uint();
    return width > 0 && n <= MAX_RECORD_FIELDS && n <= (fields.length - at) / width ? n : invalid();
  };
  const pairCount = (): number => {
    const remaining = fields.length - at;
    return remaining % 2 === 0 ? remaining / 2 : invalid();
  };
  const digest = (allowAbsent = false): Sha256Hex => {
    const text = string();
    if (!(allowAbsent && text === "") && !/^[0-9a-f]{64}$/.test(text)) invalid();
    return asSha256Hex(text);
  };
  const boolean = (binary = false): boolean => {
    const text = string();
    if (text === (binary ? "1" : "true")) return true;
    if (text === (binary ? "0" : "false")) return false;
    return invalid();
  };
  const finish = (): void => { if (at !== fields.length) invalid(); };
  return { string, uint, count, pairCount, digest, boolean, finish, invalid };
}

// Keep generic iteration outside the returned cursor (Lith supports rank 1).
export function recordRows<T>(n: number, item: () => T): T[] {
  if (!Number.isSafeInteger(n) || n < 0 || n > MAX_RECORD_FIELDS) throw new Error("invalid tier0 row count");
  const result: T[] = [];
  for (let i = 0; i < n; i++) result.push(item());
  return result;
}
