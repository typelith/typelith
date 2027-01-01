// @typelith/compiler/fe class member resolution of t5-bind: the declaring class of `#x` and private accessors /
// methods / static fields, the target of `super.x`, static methods of classes and the static class target of `new`. Only reads the whole-program index; builds no nodes.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_DEF, NO_TYPE, asBindingId, asDefRef, type BindingId, type DefKey, type DefRef,
  type ExprId, type LocalTypeId, type ModuleKey,
} from "../../../hir/ids.ts";
import { readPropNameId } from "../../../hir/tree/ops.ts";
import { HK_GLOBAL_GET, HK_PROP, TK_IDENT } from "../../../hir/schema.ts";
import {
  BIND_CLASS, BIND_IMPORT, DECL_CLASS, DECL_GETTER, DECL_METHOD, DECL_SETTER, IMP_CLASS, IMP_NAMESPACE, defRefIndex,
  isImportDefRef, isLocalDefRef, type ReadableSeg,
  DECL_FIELD,
  DECL_FLAG_AMBIENT,
  DECL_FLAG_HASH_PRIVATE,
  DECL_FLAG_PRIVATE,
  DECL_FLAG_STATIC,
} from "../../../hir/tree/segment.ts";
import { type GlobalDeclEntry } from "../../assemble/decls.ts";
import { TY_CLASS, TY_FUNC, TY_POLY_THIS, TY_IFACE, TY_OBJECT, TY_UNION, TY_UNKNOWN, TY_TPARAM, TypeTable } from "../../../hir/types/types.ts";
import type { ProgramIndex } from "../../assemble/program.ts";

/** Whether the class itself declares the private name: a property with the same string for a key is another member. */
export function classOwnsPrivateMemberInProgram(
  program: ProgramIndex,
  classDef: DefKey,
  privName: string,
): boolean {
  return program.decls.ownMember(classDef, privName, MEMBER_DECL_KINDS, "any", DECL_FLAG_HASH_PRIVATE) !== undefined;
}

/** Kinds of class member declarations (DECL_SUPER and DECL_CTOR are not looked up by name) */
const MEMBER_DECL_KINDS: readonly number[] = [DECL_FIELD, DECL_METHOD, DECL_GETTER, DECL_SETTER];

/** Declaring class of `#x`: `#x` is lexically scoped, so look in the enclosing classes (innermost first), then in the receiver's class and its ancestors. Finding none means the front-end contract is broken. */
export function resolvePrivateOwnerClassInProgram(
  program: ProgramIndex,
  typeTable: TypeTable,
  moduleKey: ModuleKey,
  enclosingClassDefs: readonly DefKey[],
  recvTypeId: LocalTypeId,
  privName: string,
): DefKey {
  const candidates = enclosingClassDefs.slice().reverse();
  const recv = recvTypeId !== NO_TYPE ? typeTable.getType(TypeTable.unwrapLocalType(typeTable, recvTypeId)) : undefined;
  const recvDef = recv?.tag === TY_CLASS ? recv.def : recv?.tag === TY_POLY_THIS ? recv.owner : undefined;
  if (recvDef !== undefined) candidates.push(recvDef, ...(program.classes.getClass(program.decls.canonicalDefKey(recvDef))?.ancestorChain ?? []));
  const owner = candidates.find((def) => classOwnsPrivateMemberInProgram(program, def, privName));
  if (owner === undefined) throw new Error(`[ICE] t5-bind: ${moduleKey}: no enclosing or receiver class declares ${privName}`);
  return program.decls.canonicalDefKey(owner);
}

/** For a namespace import `ref`, the declaration that module exports publicly as `name`. */
export function namespaceExportInProgram(program: ProgramIndex, seg: ReadableSeg, ref: DefRef | undefined, name: string): GlobalDeclEntry | undefined {
  if (ref === undefined || !isImportDefRef(ref)) return undefined;
  const imp = seg.getImport(defRefIndex(ref));
  const id = imp.kind === IMP_NAMESPACE ? program.decls.resolveExport(imp.moduleKey, name) : undefined;
  return id !== undefined ? program.decls.getDecl(id) : undefined;
}

export function lookupPrivateAccessorOrMethodInProgram(
  program: ProgramIndex,
  ownerDef: DefKey,
  privName: string,
  wantKind: "method" | "getter" | "setter",
  visibility: "hash-private" | "private" = "hash-private",
): GlobalDeclEntry | undefined {
  const canon = program.decls.canonicalDefKey(ownerDef);
  const side = visibility === "private" ? "instance" : "any";
  const flag = visibility === "private" ? DECL_FLAG_PRIVATE : DECL_FLAG_HASH_PRIVATE;
  const m = program.classes.resolveMember(canon, privName, side, wantKind);
  if (m !== undefined && m.ownerDef === canon) {
    const d = program.decls.getDecl(m.declId);
    if (d !== undefined && (d.flags & flag) !== 0) return d;
    // A public instance member rules out TS private, but a #name can still be on the other side.
    if (side === "instance") return undefined;
  }
  const kind = wantKind === "getter" ? DECL_GETTER : wantKind === "setter" ? DECL_SETTER : DECL_METHOD;
  return program.decls.ownMember(canon, privName, [kind], side, flag);
}

/** A static `#x` field of the owner class: its DECL_FIELD (a module global, read / written with HK_GLOBAL_*). */
export function lookupStaticPrivateFieldInProgram(
  program: ProgramIndex,
  ownerDef: DefKey,
  privName: string,
): GlobalDeclEntry | undefined {
  return program.decls.ownMember(ownerDef, privName, [DECL_FIELD], "static", DECL_FLAG_HASH_PRIVATE);
}

export function resolveSuperDeclInProgram(
  program: ProgramIndex,
  enclosingCls: DefKey | undefined,
  propName: string,
  wantKind: "method" | "getter" | "setter",
  callerIsStatic: boolean,
): GlobalDeclEntry | undefined {
  // `super.m` in a static member names a static member of an ancestor, in an instance member an instance one: the two
  // namespaces never mix
  const superDef = enclosingCls !== undefined ? program.classes.getClass(enclosingCls)?.superDef : undefined;
  if (superDef === undefined) return undefined;

  const member = classMember(program, NO_TYPE, superDef, propName, callerIsStatic ? "static" : "instance");
  if (wantKind === "setter" && member?.descriptor?.kind !== DECL_METHOD && member?.descriptor?.kind !== DECL_FIELD)
    return member?.setter;
  return member?.descriptor;
}

/**
 * The base prototype chain of `super` in enclosingCls is all program classes, down to a root class (no foreign or lib
 * base whose members the program does not list): a name resolveSuperDeclInProgram does not find there is implemented
 * nowhere on the chain (an optional method without a body, `m?(): R;`, which TS admits on `super`).
 */
export function superChainIsClosedInProgram(program: ProgramIndex, enclosingCls: DefKey | undefined): boolean {
  const superDef = enclosingCls !== undefined ? program.classes.getClass(enclosingCls)?.superDef : undefined;
  if (superDef === undefined) return false;
  const sup = program.classes.getClass(superDef);
  if (sup === undefined) return false;
  const chain = [superDef, ...sup.ancestorChain];
  const root = program.classes.getClass(chain[chain.length - 1]!);
  return root !== undefined && root.superDef === undefined && chain.every((d) => program.classes.getClass(d) !== undefined);
}

export function resolveStaticClassMethodDeclInProgram(
  program: ProgramIndex,
  recvCanonKey: DefKey,
  propName: string,
): GlobalDeclEntry | undefined {
  const method = classMember(program, NO_TYPE, recvCanonKey, propName, "static")?.descriptor;
  return method?.kind === DECL_METHOD ? method : undefined;
}

/**
 * A static method or accessor that uses `this` / `super`: its declared type (localTy, in this module's table) has the
 * thisType `typeof C` (written by the checker emitter), and a call passes the class it is called through as the
 * receiver (`Sub.m()` → HK_CALL_DIRECT[FLAG_CALL_THIS](C.m, [Sub, …])).
 */
export function staticDeclTakesThis(typeTable: TypeTable, decl: GlobalDeclEntry, localTy: LocalTypeId): boolean {
  if ((decl.flags & DECL_FLAG_STATIC) === 0) return false;
  const e = typeTable.getType(TypeTable.unwrapLocalType(typeTable, localTy));
  return e?.tag === TY_FUNC && e.signatures.some((s) => s.thisType !== NO_TYPE);
}

export function resolveStaticNewClassInProgram(
  seg: ReadableSeg,
  program: ProgramIndex,
  localDeclRefByBind: ReadonlyMap<BindingId, DefRef>,
  staticPropRecvRef: DefRef | undefined,
  rawCallee: ExprId,
): { readonly classRef?: DefRef; readonly expDecl?: GlobalDeclEntry; readonly classDef: DefKey } | undefined {
  const ck = seg.kindOf(rawCallee);
  if (ck === TK_IDENT) {
    const bIdx = seg.slotA(rawCallee);
    if (bIdx <= 0 || bIdx > seg.bindCount) return undefined;
    const bindId = asBindingId(bIdx);
    const bk = seg.getBind(bindId).kindAndFlags & 0xff;
    const ref = localDeclRefByBind.get(bindId);
    if (ref === undefined || ref === NO_DEF) return undefined;
    if (bk === BIND_CLASS) return { classRef: ref, classDef: program.decls.canonicalDefKey(seg.resolveDefKey(ref)) };
    if (bk === BIND_IMPORT) {
      const imp = seg.getImport(defRefIndex(ref));
      const canon = program.decls.canonicalDefKey(imp.defKey);
      if (imp.kind === IMP_CLASS || program.classes.hasClass(canon) || program.decls.resolveAndGet(canon)?.kind === DECL_CLASS) {
        return { classRef: ref, classDef: canon };
      }
    }
    return undefined;
  }
  if (ck === HK_GLOBAL_GET) {
    const ref = asDefRef(seg.slotA(rawCallee));
    if (ref === NO_DEF) return undefined;
    const canon = program.decls.canonicalDefKey(seg.resolveDefKey(ref));
    if (
      program.classes.hasClass(canon) ||
      program.decls.resolveAndGet(canon)?.kind === DECL_CLASS ||
      (isImportDefRef(ref) && seg.getImport(defRefIndex(ref)).kind === IMP_CLASS) ||
      (isLocalDefRef(ref) && seg.getDecl(defRefIndex(ref)).kind === DECL_CLASS)
    ) {
      return { classRef: ref, classDef: canon };
    }
    return undefined;
  }
  if (ck === HK_PROP) {
    const expDecl = namespaceExportInProgram(program, seg, staticPropRecvRef, seg.strings.get(readPropNameId(seg, seg.at(rawCallee, HK_PROP))));
    if (expDecl?.kind === DECL_CLASS) return { expDecl, classDef: expDecl.defKey };
  }
  return undefined;
}


// A constructor and its instances have disjoint descriptor chains. Structural
// receivers may denote either, including constructors passed through interfaces.
export interface MemberResolution {
  readonly receiver: LocalTypeId;
  readonly side: "static" | "instance" | "dynamic";
  readonly host?: DefKey;
  readonly descriptor?: GlobalDeclEntry;
  readonly setter?: GlobalDeclEntry;
  readonly fallback: "prototype" | "own" | "dynamic";
  readonly writable: boolean;
}

function classMember(program: ProgramIndex, receiver: LocalTypeId, owner: DefKey, name: string,
  side: "static" | "instance"): MemberResolution | undefined {
  const cls = program.decls.canonicalDefKey(owner);
  const chain = program.classes.getClass(cls)?.ancestorChain ?? [];
  for (const host of [cls, ...chain]) {
    // Every class value has a name and a length of its own, before the statics of its parents (classValueMember in mir/ir/own-name.ts).
    if (side === "static" && host !== cls && (name === "name" || name === "length")) return undefined;
    const descriptor = program.decls.ownMember(host, name, MEMBER_DECL_KINDS, side);
    if (!descriptor) continue;
    const ambient = (descriptor.flags & DECL_FLAG_AMBIENT) !== 0;
    // A declare field has no definition event. Ambient ABI methods, however,
    // have direct entries and no JS prototype or closure adapter.
    if (ambient && descriptor.kind !== DECL_METHOD) continue;
    const accessor = descriptor.kind === DECL_GETTER || descriptor.kind === DECL_SETTER;
    const setter = accessor ? program.decls.ownMember(host, name, [DECL_SETTER], side) : undefined;
    const read = accessor ? program.decls.ownMember(host, name, [DECL_GETTER], side) : descriptor;
    // An instance method lives on the prototype and an inherited static on an ancestor's constructor: an own
    // data property of the receiver can shadow either. A static method of the receiver's own class is that
    // class's own member and binds directly (the static call).
    const prototype = !ambient && !accessor &&
      (descriptor.kind === DECL_METHOD && side === "instance" || side === "static" && host !== cls);
    return { receiver, side, host, ...(read && { descriptor: read }), ...(setter && { setter }),
      writable: !ambient && (!accessor || setter !== undefined), fallback: prototype ? "prototype" : "own" };
  }
  return undefined;
}

// Union calls must snapshot getters before evaluating arguments. Otherwise
// join the lookup requirements without selecting any one arm's descriptor.
function joinMemberResolution(a: MemberResolution["fallback"], b: MemberResolution): MemberResolution["fallback"] {
  if (a === "dynamic" || b.fallback === "dynamic" || b.descriptor?.kind === DECL_GETTER) return "dynamic";
  return a === "prototype" ? a : b.fallback;
}

export function resolveMember(program: ProgramIndex, types: TypeTable, receiver: LocalTypeId,
  name: string, constructor?: DefKey): MemberResolution {
  const type = types.getType(TypeTable.unwrapLocalType(types, receiver));
  const cls = constructor ?? (type?.tag === TY_CLASS ? type.def : type?.tag === TY_POLY_THIS ? type.owner : undefined);
  const side = constructor !== undefined ? "static" : "instance";
  if (cls !== undefined) {
    const member = classMember(program, receiver, cls, name, side);
    if (member) return member;
  }
  if (type?.tag === TY_UNION && constructor === undefined) {
    const fallback = type.members.reduce<MemberResolution["fallback"]>(
      (a, arm) => joinMemberResolution(a, resolveMember(program, types, arm, name)), "own");
    return { receiver, side: fallback === "dynamic" ? "dynamic" : "instance", fallback, writable: true };
  }
  if (type === undefined || type.tag === TY_IFACE || type.tag === TY_OBJECT || type.tag === TY_UNKNOWN ||
      type.tag === TY_TPARAM || constructor !== undefined) {
    return { receiver, side: "dynamic", fallback: "dynamic", writable: true };
  }
  return { receiver, side, fallback: "own", writable: true };
}
