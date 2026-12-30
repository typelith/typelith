/**
 * The owners whose std methods (`O.prototype.m`) are found by name at run time. Reachability keeps those methods, and the member tables have the rows of the
 * owners (emit/objects/m5-members.ts); both read this list.
 */
export const METHOD_OWNERS = ["Array", "String", "CallableFunction", "Number", "Boolean", "BigInt"] as const;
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
  /** The member is a well-known symbol, so the path gives the function no name. */
  readonly symbol?: boolean | undefined;
}

/**
 * The members that values of an owner have, by owner and name: `I.prototype.m`, and `constructor`, which is the global that can be called as
 * `X(…)` (`Array`). The constructor is the entry without `owner`: it takes no receiver.
 */
export function stdMembersOf<T extends StdBinding>(lib: ReadonlyMap<string, T>): ReadonlyMap<string, ReadonlyMap<string, T>> {
  const out = new Map<string, Map<string, T>>();
  const callable = new Set<string>();
  const put = (owner: string, member: string, target: T): void => {
    let members = out.get(owner);
    if (members === undefined) out.set(owner, members = new Map());
    members.set(member, target);
  };
  for (const target of lib.values()) {
    if (target.member === undefined) continue;
    if (target.owner !== undefined) put(target.owner, target.member, target);
    else if (target.role === "call") callable.add(target.member);
  }
  for (const name of callable) {
    const target = lib.get(name);
    if (target !== undefined) put(name, "constructor", target);
  }
  return out;
}
