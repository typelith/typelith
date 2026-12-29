// TS types and readers for result columns and parameters.

import type { Int64Mode } from "./config.js";
import type { TypeInfo } from "./types-module.js";

/**
 * Value classes. A declared column type maps to one (`classOfDeclared`); so does an expression we can type.
 * "none": a column declared without a type; null (in `ValueClass | null`): an expression of unknown type.
 */
export type ValueClass = "int" | "int64" | "real" | "text" | "blob" | "bool" | "date" | "json" | "none";

export type Reader = "int" | "int64" | "int64Text" | "real" | "text" | "blob" | "bool" | "date" | "json";

/** How a value is read and typed: `ts` without `| null`; `cast` the brand to cast the reader's result to; reader json:
 *  text decoded with `JSON.parse(text) as ts`. */
export interface ReadPlan {
  readonly ts: string;
  readonly reader: Reader;
  readonly cast: string | null;
}

/** The plan for a value class without an override; null for "none" / unknown (an override is required). */
export function planForClass(cls: ValueClass | null, int64: Int64Mode = "auto"): ReadPlan | null {
  switch (cls) {
    case "int":
      return { ts: "number", reader: "int", cast: null };
    case "int64":
      if (int64 === "number") return { ts: "number", reader: "int", cast: null };
      if (int64 === "string") return { ts: "string", reader: "int64Text", cast: null };
      return { ts: "bigint", reader: "int64", cast: null };
    case "real":
      return { ts: "number", reader: "real", cast: null };
    case "text":
      return { ts: "string", reader: "text", cast: null };
    case "blob":
      return { ts: "Uint8Array", reader: "blob", cast: null };
    case "bool":
      return { ts: "boolean", reader: "bool", cast: null };
    case "date":
      return { ts: "Date", reader: "date", cast: null };
    case "json":
      return { ts: "unknown", reader: "json", cast: null };
    default:
      return null;
  }
}

/** Which classes a base type can be read from ("none" and unknown expressions are accepted by all). */
function compatibleClasses(base: string): readonly ValueClass[] {
  switch (base) {
    case "number":
      return ["int", "int64", "real", "bool"];
    case "bigint":
      return ["int", "int64", "bool"];
    case "string":
      return ["text", "json", "date", "int64"];
    case "boolean":
      return ["bool", "int", "int64"];
    case "Date":
      return ["date", "text", "int", "int64", "real"];
    case "Uint8Array":
      return ["blob"];
    default:
      return ["text", "json"];
  }
}

function classText(cls: ValueClass | null): string {
  switch (cls) {
    case "int":
      return "an integer";
    case "int64":
      return "a 64-bit integer";
    case "real":
      return "a real";
    case "text":
      return "a text";
    case "blob":
      return "a blob";
    case "bool":
      return "a boolean";
    case "date":
      return "a date";
    case "json":
      return "a JSON";
    default:
      return "a";
  }
}

/** The plan for base type `base` on a value of class `cls`. */
function basePlan(base: string, cls: ValueClass | null): ReadPlan {
  switch (base) {
    case "number":
      return { ts: "number", reader: cls === "int" || cls === "int64" || cls === "bool" ? "int" : "real", cast: null };
    case "bigint":
      return { ts: "bigint", reader: "int64", cast: null };
    case "string":
      return { ts: "string", reader: cls === "int64" ? "int64Text" : "text", cast: null };
    case "boolean":
      return { ts: "boolean", reader: "bool", cast: null };
    case "Date":
      return { ts: "Date", reader: "date", cast: null };
    case "Uint8Array":
      return { ts: "Uint8Array", reader: "blob", cast: null };
    default:
      throw new Error("unreachable base " + base);
  }
}

const BUILTIN: readonly string[] = ["number", "bigint", "string", "boolean", "Date", "Uint8Array"];

/** A resolved override: the plan and the types-module names it imports, or an error message. */
export interface Override {
  readonly plan: ReadPlan | null;
  readonly imports: readonly string[];
  readonly error: string | null;
}

const failed = (error: string): Override => ({ plan: null, imports: [], error });
const resolved = (plan: ReadPlan, imports: readonly string[]): Override => ({ plan, imports, error: null });

/**
 * Resolves an override type name `T` (from `"col: T"` or `-- param: p T`) for a value of class `cls` (null: unknown).
 * `types`: the types module's exports (or null when none is configured). `forParam`: JSON types are not allowed
 * (parameters bind scalar values).
 */
export function resolveOverride(
  T: string,
  cls: ValueClass | null,
  types: ReadonlyMap<string, TypeInfo> | null,
  typesRel: string | null,
  forParam: boolean,
  what: string,
): Override {
  const compatible = (base: string): boolean => cls === null || cls === "none" || compatibleClasses(base).includes(cls);
  const incompatible = (as: string): Override =>
    failed(`${what} is ${classText(cls)} value; it cannot be ${forParam ? "given" : "read"} as ${as}`);
  if (T === "unknown") {
    if (forParam) return failed(`${what}: a parameter cannot be unknown`);
    if (!compatible("json")) return incompatible("JSON");
    return resolved({ ts: "unknown", reader: "json", cast: null }, []);
  }
  if (BUILTIN.includes(T)) {
    if (!compatible(T)) return incompatible(T);
    return resolved(basePlan(T, cls), []);
  }
  const array = T.endsWith("[]");
  const name = array ? T.slice(0, -2) : T;
  if (name === "bigint") {
    return failed(`${what}: JSON cannot represent bigint (${T})`);
  }
  let imports: string[] = [];
  if (!BUILTIN.includes(name) && name !== "unknown") {
    if (types === null) return failed(`${what}: ${name} is not a built-in type and no "types" module is configured for this database`);
    const info = types.get(name);
    if (info === undefined) return failed(`${what}: ${name} is not exported by the types module ${typesRel ?? ""}`);
    if (info.kind === "unsupported") return failed(`${what}: ${name} from ${typesRel ?? ""} cannot be used because ${info.why}`);
    imports = [name];
    if (!array && info.kind === "brand") {
      if (!compatible(info.base)) return incompatible(`${name} (a ${info.base} brand)`);
      const p = basePlan(info.base, cls);
      return resolved({ ts: name, reader: p.reader, cast: name }, imports);
    }
  }
  if (forParam) return failed(`${what}: ${T} would be read as JSON; parameters bind numbers, bigints, strings, booleans, dates, blobs and their brands (pass JSON as a string)`);
  if (!compatible("json")) return incompatible(`JSON (${T})`);
  return resolved({ ts: T, reader: "json", cast: null }, imports);
}

/** The decoder expression for column `i`. */
export function readExpr(plan: ReadPlan, nullable: boolean, i: number): string {
  if (plan.reader === "json") {
    // `JSON.parse(text) as T` is the typed parse of the native subset (validated against T) and
    // plain TS elsewhere (stock lib.d.ts has no JSON.parse<T>, which tsc / the checker would reject)
    const parse = `JSON.parse(r.text(${i})) as ${plan.ts}`;
    return nullable ? `r.textOrNull(${i}) === null ? null : ${parse}` : parse;
  }
  const call = `r.${plan.reader}${nullable ? "OrNull" : ""}(${i})`;
  if (plan.cast === null) return call;
  return `${call} as ${plan.cast}${nullable ? " | null" : ""}`;
}

/** The TS type of a parameter of class `cls` (no override), or null when it has none. */
export function paramTsForClass(cls: ValueClass | null, int64: Int64Mode = "auto"): string | null {
  switch (cls) {
    case "int":
    case "real":
      return "number";
    case "int64":
      return int64 === "number" ? "number" : int64 === "string" ? "string" : "bigint";
    case "text":
    case "json":
      return "string";
    case "blob":
      return "Uint8Array";
    case "bool":
      return "boolean";
    case "date":
      return "Date";
    default:
      return null;
  }
}
