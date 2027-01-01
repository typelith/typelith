// What an object has under a name. The first step that has the name decides: the object itself, its class chain, its library type, Object.prototype.
// This module answers for the members that the program declares. Those of the library are in ProgramView.stdPrototypeMethod.

import { DECL_FIELD, DECL_FLAG_HASH_PRIVATE, DECL_GETTER, DECL_METHOD, DECL_SETTER } from "../../hir/tree/segment.ts";
import type { AccessorView, ClassView, FieldView, MethodView, ProgramView, StaticMemberView } from "./program-view.ts";

/** What a class instance has under a name. An accessor without a getter and a constructor that programs cannot name have the name too, so the search ends at them. */
export type InstanceMember =
  | { readonly kind: "field"; readonly field: FieldView }
  | { readonly kind: "accessor"; readonly getter: AccessorView | undefined; readonly setter: AccessorView | undefined }
  | { readonly kind: "method"; readonly method: MethodView }
  /** A function of the library that the object has as a member (`Math.max`). */
  | { readonly kind: "library"; readonly def: string }
  /** The class of the instance. An object literal has none of its own. */
  | { readonly kind: "constructor" };

/** The member `name` of an instance of `cls`; an abstract method is none. With `deleted` the one that is left when the instance has no field of that name any more. */
export function instanceMember(cls: ClassView, name: string, deleted = false): InstanceMember | undefined {
  const field = cls.index.field.get(name);
  if (field !== undefined && !deleted) return { kind: "field", field };
  const getter = cls.index.getter.get(name), setter = cls.index.setter.get(name);
  if (getter !== undefined || setter !== undefined) return { kind: "accessor", getter, setter };
  const method = cls.index.method.get(name);
  if (method !== undefined && !method.isAbstract) return { kind: "method", method };
  const library = cls.library?.get(name);
  if (library?.kind === "function") return { kind: "library", def: library.def };
  return name === "constructor" && cls.literalKeys === undefined ? { kind: "constructor" } : undefined;
}

/**
 * Whether something is left under `name` when the own property of an object is deleted: a member of its class, or one of Object.prototype. Only the
 * property tables look for it, so such a name is not read from its slot directly.
 */
export function uncovers(view: ProgramView, cls: ClassView | undefined, name: string): boolean {
  return view.onObjectPrototype(name) || (cls !== undefined && instanceMember(cls, name, true) !== undefined);
}

/** What a class value has under a name. `inherited`: declared by a parent, so a data property of the class value itself (in its ext table) hides it. */
export type ClassValueMember =
  | { readonly kind: "field" | "method"; readonly defKey: string; readonly inherited: boolean }
  | { readonly kind: "accessor"; readonly getter: string | undefined; readonly setter: string | undefined; readonly inherited: boolean }
  /** The `name` or `length` that the class value has as a function. */
  | { readonly kind: "function" };

/** The member `name` of the value of `cls`: its own static, then the name and length of every function, then the statics of its parents, nearest first. */
export function classValueMember(view: ProgramView, cls: string, name: string): ClassValueMember | undefined {
  const self = view.canonical(cls);
  for (let c: string | undefined = self; c !== undefined; c = superOf(view, c)) {
    const inherited = c !== self;
    if (inherited && (name === "name" || name === "length")) break;
    const own = propertyStatics(view, c).filter((m) => m.name === name).map((m) => m.decl);
    const data = own.find((d) => d.kind === DECL_FIELD || d.kind === DECL_METHOD);
    if (data !== undefined) return { kind: data.kind === DECL_FIELD ? "field" : "method", defKey: view.canonical(data.defKey), inherited };
    if (own.length === 0) continue;
    const of = (kind: number): string | undefined => {
      const d = own.find((x) => x.kind === kind);
      return d === undefined ? undefined : view.canonical(d.defKey);
    };
    return { kind: "accessor", getter: of(DECL_GETTER), setter: of(DECL_SETTER), inherited };
  }
  return name === "name" || name === "length" ? { kind: "function" } : undefined;
}

export function superOf(view: ProgramView, cls: string): string | undefined {
  const up = view.classInfo(cls)?.superDef;
  return up === undefined ? undefined : view.canonical(up);
}

/** The static members that are properties of the class value: a `#x` is none, compiled code reaches it by its declaration. */
export function propertyStatics(view: ProgramView, cls: string): readonly StaticMemberView[] {
  return view.staticMembers(cls).filter((m) => (m.decl.flags & DECL_FLAG_HASH_PRIVATE) === 0);
}
