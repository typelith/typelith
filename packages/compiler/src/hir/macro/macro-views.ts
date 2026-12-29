// The read-only views TirReader hands a macro (macro-api.ts): plain structured data over a TIR node.
import type { BindingId, DefRef, ExprId, LocalTypeId, NodeId, StrId } from "../ids.ts";

export interface IdentView {
  readonly binding: BindingId;
  readonly nameId: StrId;
  readonly name: string;
}

export interface PropAccessView {
  readonly object: ExprId;
  readonly nameId: StrId;
  readonly name: string;
}

export interface UnaryView {
  readonly op: number;
  readonly operand: ExprId;
}

export interface BinaryView {
  readonly op: number;
  readonly left: ExprId;
  readonly right: ExprId;
}

export interface CondView {
  readonly test: ExprId;
  readonly whenTrue: ExprId;
  readonly whenFalse: ExprId;
}

export interface ElemAccessView {
  readonly object: ExprId;
  readonly index: ExprId;
}

export interface ObjPropView {
  readonly key: string;
  readonly keyId: StrId;
  readonly value: ExprId;
  readonly shorthand: boolean;
}

export interface ArrowFnView {
  readonly params: readonly NodeId[];
  readonly body: NodeId;
  readonly isAsync: boolean;
}

export interface IfStmtView {
  readonly test: ExprId;
  readonly thenStmt: NodeId;
  readonly elseStmt: NodeId;
}

export interface VarDeclItemView {
  readonly binding: BindingId;
  readonly name: string;
  readonly init: ExprId;
  readonly hasPattern: boolean;
}

export interface VarStmtView {
  readonly kind: number;
  readonly decls: readonly VarDeclItemView[];
  /** The declared target: a TK_IDENT, or a pattern (TK_PAT_OBJECT / TK_PAT_ARRAY). */
  readonly target: NodeId;
}

/** One property of a TK_PAT_OBJECT: `key: target = init` (`init` NO_NODE without a default). */
export interface PatPropView {
  readonly key: string;
  /** The key is computed (`[k]: target`): `key` is then "" and `computedKey` the key expression. */
  readonly computedKey: ExprId;
  /** A TK_IDENT, or a nested pattern. */
  readonly target: NodeId;
  readonly init: ExprId;
}

/** A TK_PAT_OBJECT: its properties in source order and its rest target (`...rest`; NO_NODE without one). */
export interface ObjectPatternView {
  readonly props: readonly PatPropView[];
  readonly rest: NodeId;
}

export interface ImportMetaView {
  readonly specifier: string;
  readonly file: string;
  readonly resolvedPath: string | undefined;
  readonly importType: string | undefined;
  readonly hasNamedBindings: boolean;
  readonly isTypeOnly: boolean;
  readonly defaultName: string | undefined;
}

/** A JSX element as a macro reads it (TK_JSX_ELEM): attributes in source order, then children. */
export interface JsxElementView {
  /** Built-in tag: HK_LIT_STR; component: the tag expression. */
  readonly tag: ExprId;
  /** TK_JSX_ATTR / TK_JSX_SPREAD nodes. */
  readonly attrs: readonly NodeId[];
  readonly children: readonly ExprId[];
  /** The component's type arguments as the checker inferred or the source wrote them. */
  readonly typeArgs: readonly LocalTypeId[];
}

export interface JsxAttrView {
  readonly nameId: StrId;
  readonly name: string;
  /** NO_NODE for a value-less attribute (`<X flag/>`, which is `true`). */
  readonly value: ExprId;
}

/**
 * A class member's macro decorator (TK_DECORATOR).
 * Declaration-site only: for `accessor m` and decorated `get m()`, the checker emits the hidden backing slot (`m$storage`,
 * `DECL_FLAG_HIDDEN`, `TY_UNKNOWN`) and standard `DECL_GETTER` / `DECL_SETTER` on the declaring class itself so a macro
 * rewrites only those local slots with zero call-site interception.
 */
export interface DecoratorView {
  /** The decorator expression (`tracked`, `ns.tracked` or a factory call `tracked(…)`). */
  readonly expr: ExprId;
  /**
   * The decorated member's local DefRef on `classRef`:
   * `DECL_GETTER` for `accessor m` / `get m()`, `DECL_SETTER` for `set m(v)`, `DECL_FIELD` / `DECL_METHOD` for plain members.
   */
  readonly member: DefRef;
  readonly memberName: string;
  readonly memberKind: "accessor" | "getter" | "setter" | "method" | "field";
  readonly isStatic: boolean;
  readonly isAsync: boolean;
  readonly isGenerator: boolean;
  /** The class that declares the member (`NO_DEF` when absent). */
  readonly classRef: DefRef;
  /** Instance type of `classRef` (`NO_TYPE` when absent). */
  readonly classType: LocalTypeId;
  /** Value type `T` of the decorated member (getter return type for accessors/getters, parameter type for setters, field/method type otherwise). */
  readonly valueType: LocalTypeId;
  /** Hidden storage field `m$storage` (`DECL_FLAG_HIDDEN`) on `classRef`, `NO_DEF` when absent. */
  readonly storageField: DefRef;
  /** Backing field property name (`storageFieldName(memberName)`). */
  readonly storageName: string;
  /** The `HK_OBJ_PROP` initializer member node for `m$storage` inside `TK_CLASS_DECL` (`NO_NODE` when absent). */
  readonly storageProp: NodeId;
  /** The initializer expression inside `storageProp` (`NO_NODE` when absent). */
  readonly storageInit: ExprId;
  /** Getter `DECL_GETTER` on `classRef` for `memberName` (`NO_DEF` when absent). */
  readonly getter: DefRef;
  /** Getter `TK_FN_EXPR` node (`NO_NODE` when absent). */
  readonly getterFn: NodeId;
  /** Getter body node (`slice[0]` of `getterFn`, `NO_NODE` when absent). */
  readonly getterBody: NodeId;
  /** Setter `DECL_SETTER` on `classRef` for `memberName` (`NO_DEF` when absent). */
  readonly setter: DefRef;
  /** Setter `TK_FN_EXPR` node (`NO_NODE` when absent). */
  readonly setterFn: NodeId;
  /** Setter body node (`slice[0]` of `setterFn`, `NO_NODE` when absent). */
  readonly setterBody: NodeId;
  /** Setter parameter binding (`NO_BIND` when absent). */
  readonly setterParam: BindingId;
  /** Method body `HK_BLOCK` node (`slice[0]` of `DECL_METHOD`'s `TK_FN_EXPR`, `NO_NODE` when not a method). */
  readonly methodBody: NodeId;
  /** Return type of the method's first signature (`NO_TYPE` when not a method). */
  readonly methodReturnType: LocalTypeId;
}

