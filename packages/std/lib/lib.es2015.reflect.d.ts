// Reflect (packages/std/src/values/reflect.ts): limited support, for reading and writing `unknown`. There is no Proxy and no defineProperty /
// getPrototypeOf / setPrototypeOf / construct or other members that change object behaviour or depend on the prototype chain. deleteProperty deletes only dictionary keys (object layout is fixed
// and arrays are dense: deleting their own properties throws TypeError; a missing key gives true, as in JS).
// get / apply must state the result type (`Reflect.get(o, "name") as string`, which also passes under TypeScript's own lib, or `Reflect.get<string>(o, "name")`; without it TSS1063), and the result is checked against it
// (as with `as`: a mismatch throws TypeError; an unreadable property gives undefined, so the result type must admit undefined, else it throws).
// With a constant key get / set equal the typed access `(o as { k?: unknown }).k` (class getters / setters, writes checked by field type; writing a key the object
// does not have throws TypeError). With a non-constant key only own data properties are seen, and writes support only arrays and dictionaries. A non-object receiver throws TypeError.

/// <reference no-default-lib="true"/>

interface Reflect {
  get<T>(target: unknown, propertyKey: string | number): T;
  set(target: unknown, propertyKey: string | number, value: unknown): boolean;
  has(target: unknown, propertyKey: string | number): boolean;
  deleteProperty(target: unknown, propertyKey: string | number): boolean;
  ownKeys(target: unknown): string[];
  apply<T>(target: unknown, thisArgument: unknown, argumentsList: readonly unknown[]): T;
}

declare var Reflect: Reflect;
