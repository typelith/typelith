/**
 * The owners whose std methods (`O.prototype.m`) are found by name at run time. Reachability keeps those methods, and the member tables have the rows of the
 * owners (emit/objects/m5-members.ts); both read this list.
 */
export const METHOD_OWNERS = ["Array", "String", "CallableFunction", "Number", "Boolean", "BigInt", "Object"] as const;
export type MethodOwner = (typeof METHOD_OWNERS)[number];

/** A binding of the standard library: the function, class or value behind a spec path, and the parts of that path. */
export interface StdBinding {
  readonly def: string;
  readonly kind: string;
  /** `X(…)` or `new X(…)`, where it is a binding of its own. */
  readonly role?: "call" | "new" | undefined;
  /** The I of an instance member `I.prototype.m`, whose function takes the receiver first. Absent for a global and a static member. */
  readonly owner?: string | undefined;
  /** The global or namespace that a static member belongs to (`Math.max`: "Math"), by its own path. Absent for a global and an instance member. */
  readonly holder?: string | undefined;
  /** The last name of the path (`Math.max`: "max"), `@@x` for a well-known symbol. Absent for a runtime item. */
  readonly member?: string | undefined;
  /** The function computes the value of a property (`"text".length`). Every other function is itself the value of the member. */
  readonly accessor?: boolean | undefined;
  /** The member is a well-known symbol, so the path gives the function no name. */
  readonly symbol?: boolean | undefined;
}

/**
 * The static members of the library's objects (`Math.max`), by the class of the object and the name. They are own members of the object, and a function among
 * them takes no receiver. What the class declares itself comes first and is left out. `classOf` gives the class of the constant that is the object.
 */
export function stdObjectMembersOf<T extends StdBinding>(
  lib: ReadonlyMap<string, T>, classOf: (def: string) => string | undefined, declares: (cls: string, name: string) => boolean,
): ReadonlyMap<string, ReadonlyMap<string, T>> {
  const out = new Map<string, Map<string, T>>();
  for (const target of lib.values()) {
    const holder = target.holder === undefined ? undefined : lib.get(target.holder);
    if (holder?.kind !== "const" || target.member === undefined || target.symbol) continue;
    const cls = classOf(holder.def);
    if (cls === undefined || declares(cls, target.member)) continue;
    let members = out.get(cls);
    if (members === undefined) out.set(cls, members = new Map());
    members.set(target.member, target);
  }
  return out;
}

/** The properties of a library function that another function computes (`Object.prototype`), by name: the function they belong to, and the one that computes. */
export function stdStaticAccessorsOf<T extends StdBinding>(lib: ReadonlyMap<string, T>): ReadonlyMap<string, { readonly holder: string; readonly def: string }> {
  const out = new Map<string, { holder: string; def: string }>();
  for (const target of lib.values()) {
    const holder = target.accessor !== true || target.holder === undefined ? undefined : lib.get(target.holder);
    if (holder?.kind === "function") out.set(target.member!, { holder: holder.def, def: target.def });
  }
  return out;
}

/**
 * The members that values of an owner have, by owner and name: `I.prototype.m`, and `constructor`, which is the global function of that name
 * (`Array`). The constructor is the entry without `owner`: it takes no receiver.
 */
export function stdMembersOf<T extends StdBinding>(lib: ReadonlyMap<string, T>): ReadonlyMap<string, ReadonlyMap<string, T>> {
  const out = new Map<string, Map<string, T>>();
  const put = (owner: string, member: string, target: T): void => {
    let members = out.get(owner);
    if (members === undefined) out.set(owner, members = new Map());
    members.set(member, target);
  };
  for (const target of lib.values()) {
    if (target.member === undefined) continue;
    if (target.owner !== undefined) put(target.owner, target.member, target);
    else if (target.kind === "function" && target.role === undefined && target.holder === undefined) put(target.member, "constructor", target);
  }
  return out;
}
