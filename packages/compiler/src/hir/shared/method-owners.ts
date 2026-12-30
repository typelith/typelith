/**
 * The owners whose std methods (`O.prototype.m`) are found by name at run time. Reachability keeps those methods, and the member tables have the rows of the
 * owners (emit/objects/m5-members.ts); both read this list.
 */
export const METHOD_OWNERS = ["Array", "String", "Number", "Boolean", "BigInt"] as const;
export type MethodOwner = (typeof METHOD_OWNERS)[number];
