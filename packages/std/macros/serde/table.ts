// JSON shared by the planner and browser. Name and child references are zero-based, -1 means absent.
export const Kind = {
  any: 0, scalar: 1, bytes: 2, url: 3, temporal: 4, array: 5, set: 6, tuple: 7, map: 8,
  dict: 9, object: 10, nullable: 11, union: 12,
} as const;
export const Flag = { omit: 1, skip: 2, defaulted: 4, converted: 8, selected: 16 } as const;
type K = typeof Kind;
type Literal = string | number | boolean;
export type Field = [name: number, child: number, flags: number, wire: number, requiredKind: number];
export type Group = [tag: number, arms: number[], field: number, values: Literal[] | null];
export type PlanNode =
  | [K["any"] | K["bytes"] | K["url"]]
  | [K["scalar"], kind: string, literal: Literal | null, width: [kind: "float" | "signed" | "unsigned", bits: 32 | 64] | null]
  | [K["temporal"], factory: string]
  | [K["array"], element: number, numeric: number]
  | [K["set"], element: number, numeric: number]
  | [K["tuple"], elements: [child: number, required: number][]]
  | [K["map"], value: number, keys: string[] | null]
  | [K["dict"], value: number, maySkip: number]
  | [K["object"], fields: Field[], unknown: string, index: number, reserved: number[], count: number, maySkip: number]
  | [K["nullable"], inner: number, nullable: number, undef: number]
  | [K["union"], groups: Group[], expected: string, undef: number];
export type Table = [names: string[], nodes: PlanNode[]];
export type Plan = [table: Table, read: number, write: number, methods: number];
