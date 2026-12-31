// Values without a static type: what JSON.stringify does for every value, and lith:serde for one of type unknown.
import { FieldTable, TAG_ARRAY, TAG_BOOL, TAG_BYTES, TAG_INT, TAG_NULL, TAG_NUMBER, TAG_STRING, failSerde, type SerdeReader, type SerdeWriter } from "./serde-cursor.js";

export function readDynamic(r: SerdeReader): unknown {
  const tag = r.tag();
  if (tag === TAG_NULL) return r.readNull();
  if (tag === TAG_BOOL) return r.readBool();
  if (tag === TAG_NUMBER) return r.readFloat(64);
  if (tag === TAG_INT) return r.readInteger();
  if (tag === TAG_STRING) return r.readString();
  if (tag === TAG_BYTES) return r.readBytes();
  if (tag === TAG_ARRAY) {
    const state = r.openArray();
    const list: unknown[] = [];
    while (r.arrayNext(state)) list.push(readDynamic(r));
    return list;
  }
  const map = r.openMap();
  const fields = new FieldTable([]);
  const obj: Record<string, unknown> = {};
  while (r.mapNextField(map, fields) !== -2) obj[r.key()] = readDynamic(r);
  return obj;
}

/** What an object leaves out, and an array writes as null. */
export function isAbsent(v: unknown): boolean { return v === undefined || typeof v === "function"; }

/** A class is an object too, and can have a toJSON. */
function isPrimitive(v: unknown): boolean { return v === null || typeof v !== "object" && typeof v !== "function"; }

/** One walk over a value, and what JSON.stringify and lith:serde do differently. No member is read here: a program that only prints would keep every method. */
export abstract class DynamicWriter {
  protected readonly out: SerdeWriter<unknown>;
  /** Whether the writer has to know how many members an object has: then all are read before the first is written. */
  private readonly sized: boolean;
  /** Whether `replaced` looks at the key and the holder of every value, not only of objects. */
  protected replaces = false;
  /** The objects around the value, and how each was reached from the one before: a property, or an index. */
  protected readonly open: unknown[] = [];
  protected readonly keys: string[] = [];
  protected readonly indexes: boolean[] = [];
  constructor(out: SerdeWriter<unknown>, sized: boolean) {
    this.out = out;
    this.sized = sized;
  }

  /** What is written for a member: a value is asked for toJSON once, with its key, before anything looks at what came back. */
  abstract replaced(holder: unknown, key: string, v: unknown): unknown;
  protected abstract namesOf(v: unknown): readonly string[];
  protected abstract member(v: unknown, key: string): unknown;
  /** Writes a value that is neither JSON nor a plain object; false for any other. */
  protected abstract special(v: unknown): boolean;
  protected abstract cycle(v: unknown, key: string, isIndex: boolean): never;

  private enter(v: unknown, key: string, isIndex: boolean): void {
    for (let i = 0; i < this.open.length; i++) if (this.open[i] === v) this.cycle(v, key, isIndex);
    this.open.push(v);
    this.keys.push(key);
    this.indexes.push(isIndex);
  }
  private leave(): void {
    this.open.pop();
    this.keys.pop();
    this.indexes.pop();
  }

  /** `v` has been through `replaced`. */
  write(v: unknown, key: string, isIndex: boolean): void {
    const w = this.out;
    if (v === null) w.writeNull();
    else if (typeof v === "number") w.writeFloat(v, 64);
    else if (typeof v === "string") w.writeString(v);
    else if (typeof v === "boolean") w.writeBool(v);
    else if (Array.isArray(v)) {
      this.enter(v, key, isIndex);
      const items = v as unknown[], count = items.length;
      w.beginArray(count);
      for (let i = 0; i < count; i++) {
        // A replacer can shorten the array: the elements that are gone are undefined to it
        const e = i < items.length ? items[i] : undefined;
        if (!this.replaces && isPrimitive(e)) {
          if (e === undefined) w.writeNull();
          else this.write(e, "", true); // no one sees the key of a primitive
          continue;
        }
        const name = String(i), item = this.replaced(v, name, e);
        if (isAbsent(item)) w.writeNull();
        else this.write(item, name, true);
      }
      w.endArray();
      this.leave();
    } else if (!this.special(v)) {
      if (typeof v !== "object") failSerde("$", "wire value", 0);
      this.enter(v, key, isIndex);
      // Only the names are fixed now: a getter or a toJSON can change a member that is still to come
      const names = this.namesOf(v);
      if (this.sized) this.writeSized(v, names);
      else {
        w.beginMap(-1);
        for (let i = 0; i < names.length; i++) {
          const name = names[i]!, item = this.replaced(v, name, this.member(v, name));
          if (isAbsent(item)) continue;
          w.writeKey(name);
          this.write(item, name, false);
        }
        w.endMap();
      }
      this.leave();
    }
  }
  private writeSized(v: unknown, names: readonly string[]): void {
    const kept: string[] = [], items: unknown[] = [];
    for (const name of names) {
      const item = this.replaced(v, name, this.member(v, name));
      if (isAbsent(item)) continue;
      kept.push(name);
      items.push(item);
    }
    this.out.beginMap(kept.length);
    for (let i = 0; i < kept.length; i++) {
      this.out.writeKey(kept[i]!);
      this.write(items[i], kept[i]!, false);
    }
    this.out.endMap();
  }
}

class SerdeWalk extends DynamicWriter {
  override replaced(_holder: unknown, key: string, v: unknown): unknown {
    if (isPrimitive(v)) return v;
    const toJSON = (v as { toJSON?: unknown }).toJSON;
    return typeof toJSON === "function" ? (toJSON as (this: unknown, key: string) => unknown).call(v, key) : v;
  }
  protected override namesOf(v: unknown): readonly string[] { return Object.keys(v as object); }
  protected override member(v: unknown, key: string): unknown { return (v as Record<string, unknown>)[key]; }
  protected override special(v: unknown): boolean {
    if (typeof v === "bigint") this.out.writeInteger(v);
    else if (v instanceof Uint8Array) this.out.writeBytes(v);
    else if (v instanceof Map || v instanceof Set) failSerde("$", "plain object or array", 0);
    else return false;
    return true;
  }
  protected override cycle(): never { return failSerde("$", "a value that does not contain itself", 0); }
}

export function writeDynamic(w: SerdeWriter<unknown>, v: unknown, key = ""): void {
  const walk = new SerdeWalk(w, true);
  walk.write(walk.replaced(undefined, key, v), key, false);
}
