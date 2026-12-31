// The public contract of typed macros (t2-macro) and its default implementation. Imports neither node:* nor ../fe/*.

import {
  NO_BIND,
  NO_DEF,
  NO_EXPANSION,
  NO_NODE,
  NO_STR,
  NO_TYPE,
  asBindingId,
  asDefRef,
  asExpansionId,
  asExprId,
  asNodeId,
  asStmtId,
  asStrId,
  makeDefKey,
  splitDefKey,
  type BindingId,
  type DefKey,
  type DefRef,
  type ExpansionId,
  type ExprId,
  type LocalTypeId,
  type ModuleKey,
  type NodeId,
  type StmtId,
  type StrId,
  compareLex,
} from "../ids.ts";
import { literalClassPath } from "./macro-literal-name.ts";
import {
  createTirBuilder,
  emitCallRecv,
  emitHeadSlice,
  forEachChild,
  readCallArgAt,
  readCallArgCount,
  readCallRecvMember,
  readCallTypeArgAt,
  readCallTypeArgCount,
  readCondElse,
  readCondThen,
  readHeadSliceAt,
  readHeadSliceLen,
  readLitBigInt,
  readLitBool,
  readLitNum,
  readLitStr,
  readPropNameId,
  readPropObject,
  readSliceAt,
  readSliceLen,
  readStructSlot,
  type TirNodeBuilder,
  cloneHirSubtree,
} from "../tree/ops.ts";
import {
  ALLOW_TIR,
  AOP_ASSIGN,
  CAT_EXPR,
  FLAG_FN_ASYNC,
  HK_ARRAY_LIT,
  HK_BINARY,
  HK_BLOCK,
  HK_COND,
  HK_ELEM,
  HK_IF,
  HK_LIT_BIGINT,
  HK_LIT_BOOL,
  HK_LIT_NULL,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_LIT_UNDEF,
  HK_LOGICAL,
  HK_OBJECT_LIT,
  HK_OBJ_PROP,
  HK_PROP,
  HK_RETURN,
  HK_SUPER_CTOR, HK_THIS, TK_SUPER_PROP, TK_PRIVATE_NAME,
  HK_UNARY,
  NK_NONE,
  TK_ARROW_FN,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_CALL,
  TK_CLASS_DECL,
  TK_CLASS_EXPR,
  TK_DECORATOR,
  TK_FN_EXPR,
  TK_FOR_IN,
  TK_FUNC_DECL,
  TK_IDENT,
  TK_JSX_ATTR,
  TK_JSX_ELEM,
  TK_JSX_FRAG,
  TK_JSX_SPREAD,
  TK_NEW,
  TK_NO_SUB_TEMPLATE,
  TK_OBJ_SHORTHAND,
  TK_OBJ_SPREAD,
  TK_OPT_CALL,
  TK_OPT_ELEM,
  TK_OPT_PROP,
  TK_SPREAD,
  TK_TAGGED_TEMPLATE,
  TK_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_VAR_STMT,
  TK_PAT_OBJECT,
  TK_PAT_PROP,
  FLAG_PAT_REST,
  VAR_CONST,
  isAllowedInTir,
  schemaOf,
  type NodeKind,
  type NodeOf,
  type TirNodeKind,
} from "../schema.ts";
import {
  BIND_CLASS,
  BIND_CONST,
  BIND_CATCH,
  BIND_FUNC,
  BIND_IMPORT,
  BIND_LET,
  BIND_PARAM,
  BIND_TEMP,
  DECL_CLASS,
  DECL_CTOR,
  DECL_FIELD,
  DECL_FLAG_ASYNC,
  DECL_FLAG_AUTO_ACCESSOR,
  DECL_FLAG_ENUMERABLE,
  DECL_FLAG_GENERATOR,
  DECL_FLAG_HIDDEN,
  DECL_FLAG_LITERAL,
  DECL_FLAG_STATIC,
  DECL_FUNC,
  DECL_GETTER,
  DECL_GLOBAL,
  DECL_IFACE,
  DECL_METHOD,
  DECL_SETTER,
  IMP_CLASS,
  IMP_FUNC,
  IMP_NAMESPACE,
  IMP_TYPE,
  IMP_VALUE,
  defRefIndex,
  isImportDefRef,
  isLocalDefRef,
  makeImportDefRef,
  makeLocalDefRef,
  storageFieldName,
  type BindRecord,
  type CollectionEntry,
  type DeclRecord,
  type ImportRecord,
  type WorkSeg,
} from "../tree/segment.ts";
import { isSubtypeOf } from "../types/subtype-driver.ts";
import { bindTypeArguments, inferTypeArgs, substituteLocalType } from "../types/type-subst.ts";
import type { TypeContext } from "../types/template-match.ts";
import {
  TY_BOX,
  TY_CLASS,
  TY_DELAYED,
  TY_FUNC,
  TY_IFACE,
  TY_INTERSECTION,
  TY_OBJECT,
  TY_POLY_THIS,
  TY_TPARAM,
  TY_VOID,
  TypeTable,
  type FuncSig,
  type FuncSigInput,
  type ObjectMember,
  type ObjectTypeInput,
  type PrimitiveTypeTag,
  type TupleElemInput,
  type TypeEntry,
} from "../types/types.ts";
import { internTypeEntry } from "../wire/type-wire.ts";
import {
  isValidBind, isValidDef, isValidLocalDef,
  TSS0011,
  TSS0018,
  type MacroWarningCode,
  TSS0014,
  TSS0015,
  TSS0016,
  type TirVerifyDiag,
  type TirVerifyDiagCode,
} from "../verify/verify.ts";

export { TSS0011 };

// ---- 1. The error of a macro that breaks the contract (carries a TirVerifyDiag, which t2-macro turns into a user diagnostic) ----

export class MacroContractError extends Error {
  readonly code: string;
  readonly diag: TirVerifyDiag;

  constructor(diag: TirVerifyDiag) {
    super(`[${diag.code}] ${diag.message}`);
    this.name = "MacroContractError";
    this.code = diag.code;
    this.diag = diag;
  }
}

// ---- 2. TirReader: read-only queries on the tree (hides the raw nodes / extra arrays and the HIR-only kinds) ----

export type {
  IdentView, PropAccessView, UnaryView, BinaryView, CondView, ElemAccessView, ObjPropView, ArrowFnView, IfStmtView, VarDeclItemView, VarStmtView, ImportMetaView, JsxElementView, JsxAttrView, DecoratorView,
  PatPropView, ObjectPatternView,
} from "./macro-views.ts";
import { captured } from "./captures.ts";
import type {
  IdentView, PropAccessView, UnaryView, BinaryView, CondView, ElemAccessView, ObjPropView, ArrowFnView, IfStmtView, VarStmtView, ImportMetaView, JsxElementView, JsxAttrView, DecoratorView,
  PatPropView, ObjectPatternView,
} from "./macro-views.ts";
import type { TargetOs } from "../../util/target.ts";

/**
 * The node a macro was triggered at: a call of a trigger export, a tagged template whose tag is one (`t\`…\``),
 * a JSX element / fragment, or a class member's decorator (`TK_DECORATOR`, a module-level statement the macro must consume:
 * `editor.replaceNode(ctx.site, editor.block([]))` when it leaves nothing in its place).
 */
export type MacroSiteKind =
  | typeof TK_CALL
  | typeof TK_TAGGED_TEMPLATE
  | typeof TK_JSX_ELEM
  | typeof TK_JSX_FRAG
  | typeof TK_DECORATOR;
export const MACRO_SITE_KINDS: readonly MacroSiteKind[] = [
  TK_CALL,
  TK_TAGGED_TEMPLATE,
  TK_JSX_ELEM,
  TK_JSX_FRAG,
  TK_DECORATOR,
];

type MacroCallNode = NodeOf<typeof TK_CALL | typeof TK_OPT_CALL | typeof TK_NEW | typeof TK_TAGGED_TEMPLATE | typeof HK_SUPER_CTOR>;

export interface TirReader {
  readonly moduleKey: ModuleKey;
  readonly filePath?: string | undefined;
  roots(): readonly NodeId[];
  kindOf(id: NodeId): TirNodeKind | typeof NK_NONE;
  is<K extends TirNodeKind>(id: NodeId, kind: K): boolean;
  at<K extends TirNodeKind>(id: NodeId, kind: K): NodeOf<K>;
  flagsOf(id: NodeId): number;
  typeOf(id: NodeId): LocalTypeId;
  posOf(id: NodeId): number;
  originOf(id: NodeId): NodeId;
  expansionOf(id: NodeId): ExpansionId;
  forEachChild(id: NodeId, cb: (child: NodeId) => void): void;
  childrenOf(id: NodeId): readonly NodeId[];

  getString(id: StrId): string;
  readNum(id: NodeOf<typeof HK_LIT_NUM>): number;
  readBigInt(id: NodeOf<typeof HK_LIT_BIGINT>): bigint;
  readStr(id: NodeOf<typeof HK_LIT_STR>): string;
  readBool(id: NodeOf<typeof HK_LIT_BOOL>): boolean;
  readIdent(id: NodeOf<typeof TK_IDENT>): IdentView;
  readProp(id: NodeOf<typeof HK_PROP | typeof TK_OPT_PROP>): PropAccessView;
  /** The callee; of a tagged template, its tag. */
  readCallee(id: NodeOf<typeof TK_CALL | typeof TK_OPT_CALL | typeof TK_NEW | typeof TK_TAGGED_TEMPLATE>): ExprId;
  /** A tagged template's arguments are `[cooked HK_ARRAY_LIT, raw HK_ARRAY_LIT, ...substitutions]` (hir/tree/ops.ts). */
  readCallArgs(id: MacroCallNode): readonly ExprId[];
  readCallTypeArgs(id: MacroCallNode): readonly LocalTypeId[];

  readJsxElement(id: NodeOf<typeof TK_JSX_ELEM>): JsxElementView;
  readJsxChildren(id: NodeOf<typeof TK_JSX_FRAG>): readonly ExprId[];
  readJsxAttr(id: NodeOf<typeof TK_JSX_ATTR>): JsxAttrView;
  readJsxSpread(id: NodeOf<typeof TK_JSX_SPREAD>): ExprId;
  readDecorator(id: NodeOf<typeof TK_DECORATOR>): DecoratorView;

  readUnary(id: ExprId): UnaryView;
  readBinary(id: ExprId): BinaryView;
  readCond(id: ExprId): CondView;
  readElem(id: ExprId): ElemAccessView;
  readArrayElems(id: ExprId): readonly ExprId[];
  readObjectProps(id: ExprId): readonly NodeId[];
  readObjProp(id: NodeId): ObjPropView;
  readNoSubTemplate(id: ExprId): string;
  readTemplateParts(id: ExprId): readonly ExprId[];
  readTypeAssert(id: ExprId): ExprId;
  readSpread(id: NodeId): ExprId;
  readArrowFn(id: ExprId): ArrowFnView;
  readBlockStmts(id: NodeId): readonly NodeId[];
  readIf(id: NodeId): IfStmtView;
  readReturn(id: NodeId): ExprId;
  readVarStmt(id: NodeId): VarStmtView;
  readObjectPattern(id: NodeId): ObjectPatternView;
  readImportMeta(index: number): ImportMetaView | undefined;
  resolveTargetDef(expr: ExprId): DefKey | undefined;
  /** What a function takes from the function around it (`local variable .k.`, `.this.`), undefined when it could stand at the top of the module. */
  capturedBy(fn: NodeId): string | undefined;

  bindCount(): number;
  getBind(id: BindingId): BindRecord;
  /** SEC_IMPORTS index of this binding, or -1 for a local binding. */
  importIndexOf(id: BindingId): number;
  /** Whether the module exports the declaration behind a binding. */
  isExported(id: BindingId): boolean;
  importCount(): number;
  getImport(index: number): ImportRecord;
  findImportDefRef(defKey: DefKey): DefRef | undefined;
  declCount(): number;
  getDecl(index: number): DeclRecord;
  findLocalDeclDefRef(declPath: string): DefRef | undefined;
  resolveDefKey(ref: DefRef): DefKey;
}

// ---- 3. TirEditor: restricted construction of nodes and local types (no classes, no HIR-only kinds, no DefKey that is not imported, no TY_BOX) ----

export type AllowedMacroBindKind =
  | typeof BIND_LET
  | typeof BIND_CONST
  | typeof BIND_PARAM
  | typeof BIND_TEMP;

export interface PrivateFuncDeclResult {
  readonly defRef: DefRef;
  readonly bindingId: BindingId;
  readonly declNode: NodeOf<typeof TK_FUNC_DECL>;
}

/** A function of the module that a macro generates; it may be called before it has a body, also by itself. */
export interface GeneratedFunction {
  call(args: readonly ExprId[]): ExprId;
  /** The body; `param(i)` writes a fresh read of a parameter. */
  define(body: (param: (index: number) => ExprId) => readonly NodeId[]): void;
}

/** A member of `TirEditor.object`: a data property, a getter, a setter, or a getter+setter pair. */
export type MacroObjectMember =
  | { readonly name: string; readonly value: ExprId }
  | { readonly name: string; readonly get: ExprId; readonly set?: (value: () => ExprId) => ExprId | StmtId }
  | { readonly name: string; readonly set: (value: () => ExprId) => ExprId | StmtId };

export interface TirEditor extends Omit<TirNodeBuilder, "work" | "forInStmt"> {
  forInStmt(left: NodeId, obj: ExprId, body: StmtId, label?: StrId): NodeOf<typeof TK_FOR_IN>;
  /** Legacy macros may still pass the dictionary hint. All for-in loops now check for deleted keys. */
  forInStmt(left: NodeId, obj: ExprId, body: StmtId, isDict?: boolean, label?: StrId): NodeOf<typeof TK_FOR_IN>;
  internStr(text: string): StrId;
  withOrigin<T>(originNode: NodeId, fn: () => T): T;

  /**
   * The DefRef under which this module may use a DefKey:
   * - a declaration of this module: from SEC_DECLS;
   * - one of another module: it has to be in SEC_IMPORTS already, otherwise MacroContractError(TSS0015).
   */
  resolveAllowedDefRef(defKey: DefKey): DefRef;

  /** The local binding of an external symbol that is in SEC_IMPORTS; MacroContractError(TSS0015) if it is not imported. */
  requireImportedBinding(defKey: DefKey): BindingId;

  /** A new local binding. Refuses TY_BOX and types outside the model (TSS0016), and an ownerOrDef out of range (TSS0015). */
  addLocalBind(
    name: string,
    typeId: LocalTypeId,
    kind?: AllowedMacroBindKind,
    ownerOrDef?: DefRef,
  ): BindingId;

  /** A new helper function private to the module (SEC_EXPORTS and so exportDeclHash stay the same). */
  addPrivateFuncDecl(
    name: string,
    sigTypeId: LocalTypeId,
    body: NodeId,
    params?: ArrayLike<NodeId>,
    flags?: number,
  ): PrivateFuncDeclResult;

  /** Declares a private function of the module. It is not removed when it stays unused. */
  declareFunction(name: string, params: readonly { readonly name: string; readonly type: LocalTypeId }[], result: LocalTypeId): GeneratedFunction;
  /** `catch (name) { … }`; `body` gets a function that writes a fresh read of the error, whose type is unknown. */
  catchError(name: string, body: (error: () => ExprId) => readonly NodeId[]): NodeId;

  /** Replaces the place that triggered the macro (ctx.site) by an expression or statement, which gets the macro's ExpansionId. */
  replaceSiteWith(replacement: NodeId): void;

  /**
   * Detach `target`'s payload into a fresh `NodeId` in O(1), leaving `target` as `HK_LIT_UNDEF` so the caller can
   * wrap the original expression/block and call `replaceNode(target, wrapper)` without creating a self-cycle.
   */
  moveNode(target: NodeId): NodeId;
  /** A copy of an expression that stays where it is. */
  copyNode(node: NodeId): NodeId;

  /** Build a `TK_JSX_ELEM` node carrying the module's jsx-runtime factory `DefRef` (for iterative JSX expansion such as `<Trans>`). */
  jsxElem(
    typeId: LocalTypeId,
    tag: ExprId,
    attrs: ArrayLike<NodeId>,
    children: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): ExprId;

  // ---- Builders: what a macro writes most (JSX to runtime calls, typed closures, props objects, storage init updates) ----

  /**
   * Bind a value export of another module (adds its SEC_IMPORTS row when missing). The source must already evaluate that
   * module before this one: this module requests it, itself or through the modules it requests (an implicit jsx-runtime
   * import counts, a type import does not). The module edges, and with them the init order, are the front end's.
   * In a finalize context (`createTirFinalizeCtx`), any program module may be imported.
   */
  importValue(defKey: DefKey): BindingId;
  /** `f(...args)` of a function export, typed by its first signature's return type unless `resultType` is given. */
  callDef(defKey: DefKey, args: ArrayLike<ExprId>, typeArgs?: ArrayLike<LocalTypeId>, resultType?: LocalTypeId): ExprId;
  /**
   * `(p0, …) => body` of function type `fnType` (its first signature types the parameters). `body` gets `param(i)`, which
   * writes a fresh read of parameter i (a node has one owner: call it once per use).
   */
  closure(fnType: LocalTypeId, paramNames: readonly string[], body: (param: (index: number) => ExprId) => ExprId): ExprId;
  /** Evaluates `args`, which it moves, once and in order before `build` reads them. */
  withArguments(result: LocalTypeId, args: readonly ExprId[], build: (read: (index: number) => ExprId) => ExprId): ExprId;
  /**
   * `{ k: v, get g() { return e }, set g(v) { ... }, … }` of object type `typeId`, members in the given order. Data
   * properties only: an HK_OBJECT_LIT. With a getter or setter: a literal class (DECL_FLAG_LITERAL, as the checker writes an
   * object literal with accessors) and its construction; accessor bodies may read locals of the enclosing
   * function. In a literal class a member's type is the target type's property type (the value's type when the target has no
   * such property); an HK_OBJECT_LIT keeps the values' own types.
   */
  object(typeId: LocalTypeId, props: readonly MacroObjectMember[]): ExprId;
  /**
   * Replace the initializer expression (`slotA`) of an `HK_OBJ_PROP` member node (e.g., `DecoratorView.storageProp`),
   * preserving its `flags` (such as `DECL_FLAG_STATIC`), `typeId`, and property name `StrId`. Allows wrapping the
   * existing `storageInit` node inside `value` without creating a self-referential node cycle.
   */
  setObjPropValue(prop: NodeOf<typeof HK_OBJ_PROP>, value: ExprId): void;

  /** Overwrites a node with another one (no class nodes and no HIR-only kinds). */
  replaceNode(target: NodeId, replacement: NodeId): void;

  /** Sets the children of a slice node such as HK_BLOCK or HK_ARRAY_LIT. */
  replaceSliceNodes(target: NodeId, items: ArrayLike<NodeId>): void;

  /** Appends a statement to the top level of the module, such as a private helper function. */
  appendModuleStmt(stmt: StmtId): void;
  /**
   * A module-prologue constant `const name = init()`: placed before the module's own top-level statements, so <module_init>
   * evaluates it once before any of them (init may read imports only). Deduplicated by the content key `key` within the
   * module (a repeat returns the first binding without calling init); `name` is suffixed when the module already declares it.
   */
  prologueConst(key: string, name: string, init: () => ExprId): BindingId;

  // ---- Interning of local types (TY_BOX and types outside the model are refused with TSS0016) ----
  internType(entry: TypeEntry<LocalTypeId>): LocalTypeId;
  internPrimitiveType(tag: PrimitiveTypeTag): LocalTypeId;
  internObjectType(input: ObjectTypeInput<LocalTypeId>): LocalTypeId;
  internArrayType(elem: LocalTypeId, readonly?: boolean): LocalTypeId;
  internTupleType(elements: readonly TupleElemInput<LocalTypeId>[], readonly?: boolean): LocalTypeId;
  internFuncType(signatures: readonly FuncSigInput<LocalTypeId>[]): LocalTypeId;
  internUnionType(members: readonly LocalTypeId[]): LocalTypeId;
  internIntersectionType(members: readonly LocalTypeId[]): LocalTypeId;
}

// ---- 4. TypeQueries: types and declarations of other modules (a DefKey of another module is recorded in macroDeps) ----

export interface MacroDeclView {
  readonly defKey: DefKey;
  readonly moduleKey: ModuleKey;
  readonly declPath: string;
  readonly kind: number;
  readonly localTypeId: LocalTypeId;
  readonly members?: readonly ObjectMember<LocalTypeId>[];
}

export interface TypeQueries {
  getType(id: LocalTypeId): TypeEntry<LocalTypeId> | undefined;
  typeOfNode(id: NodeId): LocalTypeId;
  getPropertiesOf(id: LocalTypeId): readonly ObjectMember<LocalTypeId>[];
  isSubtypeOf(subId: LocalTypeId, supId: LocalTypeId): boolean;
  /** The parameter types of `fnTy`'s selected (or first matching) call signature, its type parameters bound to `typeArgs` in order (or inferred from `argTypes`). */
  instantiateParams(fnTy: LocalTypeId, typeArgs: readonly LocalTypeId[], sigIndex?: number, argTypes?: readonly LocalTypeId[]): readonly LocalTypeId[] | undefined;
  /** The structure of a declaration by its DefKey; one of another module is recorded in macroDeps. */
  lookupDecl(defKey: DefKey): MacroDeclView | undefined;
  /** The type behind aliases, an interface as its members and signatures; one of another module is recorded in macroDeps. */
  structureOf(id: LocalTypeId): TypeEntry<LocalTypeId> | undefined;
  /** The type behind aliases, an interface as such. */
  unaliased(id: LocalTypeId): LocalTypeId;
  /** Which 64-bit integer of lith:scalar the type is; behind the alias it is a bigint. */
  wideInteger(id: LocalTypeId): "i64" | "u64" | undefined;
  /** The name in the library of ECMAScript that a class or interface has there (`Map`, `Temporal.PlainDate`), undefined for any other. */
  libraryName(defKey: DefKey): string | undefined;
  /** The type of a static method of a class. */
  staticMethod(cls: DefKey, name: string): LocalTypeId | undefined;
  /** Whether undefined is a value of the type; not for one that is a type parameter. */
  allowsUndefined(id: LocalTypeId): boolean;
  /** The one key of a declaration that can be reached under several names. */
  canonicalDef(defKey: DefKey): DefKey;
  /** The same text for the same type, in every module. */
  keyOf(id: LocalTypeId): string;
  /** The other modules this expansion has read so far, sorted, without duplicates. */
  macroDeps(): readonly ModuleKey[];
}

// ---- 5. TirMacroContext, the context a typed macro gets, and its default constructor createTirMacroCtx ----

/** Lexical identity of an original development-build site. Opaque paths,
 * independent of node numbering. Repeated sites require a separate instance key. */
export interface DeclarationIdentity {
  readonly moduleKey: ModuleKey;
  readonly parent: string;
  /** Enclosed by a function body, including a method or an arrow in a field initializer. */
  readonly inFunction: boolean;
  readonly name: string;
  readonly target: DefKey | undefined;
  /** For JSX, count only unkeyed siblings of the same tag in this lexical parent.
   * A keyed site uses its runtime key instead. No prop or text values enter this count. */
  readonly ordinal: number;
  readonly jsxKeyed?: boolean;
  ambiguous: boolean;
  readonly typeKey: string;
}

export interface TirMacroContext {
  readonly declaration: DeclarationIdentity | undefined;
  /** The node that named the macro. */
  readonly site: NodeOf<MacroSiteKind>;
  /** The project being built: its directory, build profile and locales, and its files read as macro inputs. */
  readonly project: MacroProject;
  /** The project's options for this macro (package.json "lith": { "macros": { "<package>": … } }), undefined when none. */
  readonly options: unknown;
  /**
   * The directory of the macro's own package on the machine that compiles, "" outside a build: where its data files are. Not for
   * emitted code. The files are part of the package's content hash, so a changed one expands every module again.
   */
  readonly packageDir: string;
  readonly expansionId: ExpansionId;
  readonly reader: TirReader;
  readonly editor: TirEditor;
  readonly types: TypeQueries;
  /** `code`: a diagnostic code of the package's own. */
  reportError(at: NodeId, message: string, code?: string): void;
  /** State that all expansions of this module share, made on first use: functions they generate once, say. `key` is the macro's own. */
  shared<T>(key: object, init: () => T): T;
  /**
   * Report a warning at `at`: the same structured diagnostic as `reportError` with severity "warning" (`TSS0018`). It does not fail the
   * build; the CLI prints it as `warning TSS0018` (also for `lith check`). The warning is stored with the module's HIR
   * cache entry and reported again on a cache hit. `code` names a macro-specific warning (TSS0019 / TSS0020, Lapis'
   * DX checks); the default is TSS0018.
   */
  reportWarning(at: NodeId, message: string, code?: MacroWarningCode): void;
  /**
   * Record a structured collection entry (styles, icons, keyframes, i18n messages) in this module's segment
   * (SEC_COLLECTIONS, cached with it). Program assembly gathers every module's entries in module init order, the first
   * entry of a namespace + key wins, and hands them to the macro package's finalize entry. No virtual source files.
   */
  emitCollection(namespace: string, key: string, payload: string): void;
}

/**
 * The project a macro expands for: what the driver knows about the build, so no macro option has to repeat
 * it. `readText` reads a project file (relative to `dir`, or rooted at `/@app`) and records it as an input of the build: a
 * change to it invalidates the cached expansions like a change to the macro's options does (driver/cli.ts).
 */
export interface MacroProject {
  /** Build target, independent of the host running the macro. */
  readonly targetOs?: TargetOs | undefined;
  /** The virtual project directory /@app. */
  readonly dir: string;
  /** A dev build (`lith build` without `--release`, `lith watch`). */
  readonly dev: boolean;
  /**
   * A `lith dev --inspect` build. A macro may then emit inspector-only code (Lapis: each JSX element's creation
   * site); the macro environment hash includes it, so inspect and plain expansions never share an HIR cache entry.
   */
  readonly inspect?: boolean | undefined;
  /** The project's `"lith": { "locales" }` (the default list when it has none). */
  readonly locales: readonly string[];
  /** An option of the project that names a file or directory, relative to the project or absolute, as a path below `dir`. */
  rooted(path: string): string;
  readText(path: string): string | undefined;
  /**
   * Read a project file's bytes as a static asset (a font a theme names, a data file) and get its `asset://` URI, the
   * same URI an `import x from "./file"` of that file has (`fetch(uri)` and `<Image src>` read it; release links the bytes
   * into the read-only asset section, dev reads the source file). The path is relative to `dir` or rooted at `/@app`;
   * `undefined` when the file does not exist. The asset is registered for the build only when called from a `finalize`
   * entry: expansions are cached per module, so an expansion that needs the file linked must have the module import it,
   * and the bytes read there are not recorded as a build input (a changed file is picked up through the asset watch).
   */
  readAsset(path: string): { readonly uri: string; readonly bytes: Uint8Array } | undefined;
}

/** A project with no files (unit tests and tools that run a macro outside a build). */
export const NO_PROJECT: MacroProject = { dir: "", dev: true, locales: ["en"], rooted: (path) => path, readText: () => undefined, readAsset: () => undefined };

/**
 * The context of a macro package's `finalize` entry: builds one synthetic prelude module from the
 * program's gathered collections (`SEC_COLLECTIONS`, in module init order, first namespace + key wins). Top-level
 * statements go in with `editor.appendModuleStmt`, and `editor.importValue` / `callDef` may import any program module
 * (those imports are the synthetic module's ordinary dependency edges). There is no site: `editor.replaceSiteWith` is a
 * contract error.
 */
export interface TirFinalizeContext {
  readonly options: unknown;
  /** As `TirMacroContext.packageDir`. */
  readonly packageDir: string;
  readonly project: MacroProject;
  readonly collections: readonly CollectionEntry[];
  readonly reader: TirReader;
  readonly editor: TirEditor;
  readonly types: TypeQueries;
  reportError(at: NodeId, message: string): void;
}

export interface MacroFinalizationSession extends TirFinalizeContext {
  readonly typeTable: TypeTable;
  readonly diagnostics: readonly TirVerifyDiag[];
}

export interface CreateTirFinalizeCtxOptions {
  /** The synthetic module's (empty) TIR segment. */
  readonly work: WorkSeg;
  readonly collections: readonly CollectionEntry[];
  readonly options?: unknown;
  readonly packageDir?: string | undefined;
  readonly project?: MacroProject | undefined;
  readonly typeTable?: TypeTable;
  readonly resolver?: ExternalTypeResolver;
}

export interface ExternalTypeResolver {
  readonly typeCtx?: TypeContext<LocalTypeId>;
  readonly resolveExternalDecl?: (defKey: DefKey, typeTable: TypeTable) => MacroDeclView | undefined;
  readonly resolveNominalMembers?: (
    defKey: DefKey,
    typeArgs: readonly LocalTypeId[],
    typeTable: TypeTable,
  ) => readonly ObjectMember<LocalTypeId>[] | undefined;
  readonly libraryName?: (defKey: DefKey) => string | undefined;
  readonly staticMethod?: (cls: DefKey, name: string, typeTable: TypeTable) => LocalTypeId | undefined;
  readonly allowsUndefined?: (id: LocalTypeId, typeTable: TypeTable) => boolean;
  readonly expandIface?: (defKey: DefKey, typeArgs: readonly LocalTypeId[], typeTable: TypeTable) => LocalTypeId | undefined;
  readonly onMacroDep?: (moduleKey: ModuleKey) => void;
  readonly canImportModule?: (moduleKey: ModuleKey) => boolean;
  readonly canonicalDefKey?: (defKey: DefKey) => DefKey;
  /** The declaration import row `index` stands for: a row the source wrote holds a public export name, one a macro added a declaration key. */
  readonly importTarget?: (index: number) => DefKey;
  /** Whether import row `index` stands for the declaration a macro names `defKey`. */
  readonly importNames?: (index: number, defKey: DefKey) => boolean;
}

export interface CreateTirMacroCtxOptions {
  readonly declaration?: DeclarationIdentity | undefined;
  readonly work: WorkSeg;
  /** The node that names the macro. */
  readonly site?: NodeOf<MacroSiteKind> | undefined;
  readonly options?: unknown;
  readonly packageDir?: string | undefined;
  readonly project?: MacroProject | undefined;
  readonly filePath?: string | undefined;
  readonly readImportMeta?: ((index: number) => ImportMetaView | undefined) | undefined;
  readonly expansionId: ExpansionId;
  readonly typeTable?: TypeTable;
  readonly resolver?: ExternalTypeResolver;
  readonly onDiagnostic?: (diag: TirVerifyDiag) => void;
  readonly shared?: Map<object, unknown> | undefined;
  /** A macro of the standard library may call every module of it, also one that the program does not import. */
  readonly ofLibrary?: boolean | undefined;
}

export interface MacroExpansionSession extends TirMacroContext {
  readonly typeTable: TypeTable;
  readonly diagnostics: readonly TirVerifyDiag[];
  getMacroDeps(): readonly ModuleKey[];
  /** Whether this expansion changed the program's tree, at the site or around it (another round may find new sites). */
  hasEdited(): boolean;
}

/** Find the HK_OBJ_PROP initializer node for hidden storage field `storageName` inside `classRef`'s TK_CLASS_DECL. */
function findStoragePropNode(work: WorkSeg, classRef: DefRef, storageName: string, isStatic: boolean): NodeId {
  if (classRef === NO_DEF) return NO_NODE;
  const fieldStr = work.internStr(storageName);
  const matchClass = (clsNode: NodeId): NodeId => {
    for (let i = 0; i < readHeadSliceLen(work, clsNode); i++) {
      const m = readHeadSliceAt(work, clsNode, i);
      if (
        work.is(m, HK_OBJ_PROP) &&
        work.slotB(m) === (fieldStr as number) &&
        ((work.flagsOf(m) & DECL_FLAG_STATIC) !== 0) === isStatic
      ) {
        return m;
      }
    }
    return NO_NODE;
  };
  for (let r = 0; r < work.rootCount(); r++) {
    const root = work.rootAt(r);
    if (work.is(root, TK_CLASS_DECL) && work.slotA(root) === (classRef as number)) {
      return matchClass(root);
    }
  }
  for (let n = 1; n < work.nodeCount; n++) {
    const nid = asNodeId(n);
    if (work.is(nid, TK_CLASS_DECL) && work.slotA(nid) === (classRef as number)) {
      return matchClass(nid);
    }
  }
  return NO_NODE;
}

export function createTirMacroCtx(
  opts: CreateTirMacroCtxOptions,
): MacroExpansionSession {
  const { work, expansionId } = opts;
  if (expansionId === NO_EXPANSION || (expansionId as number) <= 0) {
    throw new RangeError(`createTirMacroCtx requires positive ExpansionId, got ${expansionId}`);
  }
  const site = (opts.site ?? NO_NODE) as NodeOf<MacroSiteKind>;
  if (!MACRO_SITE_KINDS.some((k) => work.is(site, k))) {
    throw new TypeError(`createTirMacroCtx: node ${site} is not a macro site`);
  }
  work.hasMacroCalls = true;
  return buildMacroCtx(opts, site);
}

/** The finalize context over a synthetic module's empty segment (TirFinalizeContext). */
export function createTirFinalizeCtx(
  opts: CreateTirFinalizeCtxOptions,
): MacroFinalizationSession {
  const s = buildMacroCtx(
    {
      work: opts.work,
      options: opts.options,
      packageDir: opts.packageDir,
      project: opts.project,
      expansionId: asExpansionId(1),
      typeTable: opts.typeTable,
      resolver: opts.resolver,
    },
    undefined,
  );
  return {
    options: s.options,
    packageDir: s.packageDir,
    project: s.project,
    collections: opts.collections,
    reader: s.reader,
    editor: s.editor,
    types: s.types,
    typeTable: s.typeTable,
    diagnostics: s.diagnostics,
    reportError: (at, message) => s.reportError(at, message),
  };
}

function buildMacroCtx(
  opts: {
    readonly declaration?: DeclarationIdentity | undefined;
    readonly work: WorkSeg;
    readonly options?: unknown;
    readonly packageDir?: string | undefined;
    readonly project?: MacroProject | undefined;
    readonly filePath?: string | undefined;
    readonly readImportMeta?: ((index: number) => ImportMetaView | undefined) | undefined;
    readonly expansionId: ExpansionId;
    readonly typeTable?: TypeTable | undefined;
    readonly resolver?: ExternalTypeResolver | undefined;
    readonly onDiagnostic?: ((diag: TirVerifyDiag) => void) | undefined;
    readonly shared?: Map<object, unknown> | undefined;
    readonly ofLibrary?: boolean | undefined;
  },
  siteOrNone: NodeOf<MacroSiteKind> | undefined,
): MacroExpansionSession {
  const { work, expansionId, resolver, onDiagnostic } = opts;
  let ownShared: Map<object, unknown> | undefined;
  // A finalize context has no site: its nodes have no origin, and it may add import edges to any module of the program.
  const finalize = siteOrNone === undefined;
  const site = (siteOrNone ?? NO_NODE) as NodeOf<MacroSiteKind>;
  // Capture the module's jsx-runtime factory DefRef up front so editor.jsxElem works even after site is replaced.
  let moduleJsxFactory: DefRef =
    site !== NO_NODE && work.is(site, TK_JSX_ELEM)
      ? asDefRef(readCallRecvMember(work, site))
      : site !== NO_NODE && work.is(site, TK_JSX_FRAG)
        ? asDefRef(work.slotA(site))
        : NO_DEF;
  if (moduleJsxFactory === NO_DEF) {
    for (let i = 0; i < work.importCount; i++) {
      // the factory of the jsx-runtime module, not any import that happens to be called jsx
      if (work.getImport(i).declPath === "jsx" && /jsx-(dev-)?runtime/.test(work.getImport(i).moduleKey)) {
        moduleJsxFactory = makeImportDefRef(i);
        break;
      }
    }
  }

  const typeTable: TypeTable = opts.typeTable ?? work.types;
  work.types = typeTable;

  const diagnostics: TirVerifyDiag[] = [];
  const recordedDeps = new Set<ModuleKey>();
  let activeOrigin: NodeId = site;
  let edited = false;

  const recordDep = (targetMod: ModuleKey): void => {
    if (targetMod === work.moduleKey) return;
    if (!recordedDeps.has(targetMod)) {
      recordedDeps.add(targetMod);
    }
    resolver?.onMacroDep?.(targetMod);
  };

  const makeContractDiag = (code: string, atNode: NodeId, message: string, severity?: "warning"): TirVerifyDiag => {
    const anchor = atNode !== NO_NODE ? atNode : activeOrigin;
    return {
      ...(severity !== undefined ? { severity } : {}),
      code,
      message,
      moduleKey: work.moduleKey,
      nodeId: anchor,
      pos: work.posOf(anchor),
      origin: work.originOf(anchor),
      expansionId,
      isInternalContractError: false,
    };
  };

  const throwContractError = (code: TirVerifyDiagCode, message: string, atNode: NodeId = activeOrigin): never => {
    const diag = makeContractDiag(code, atNode, message);
    diagnostics.push(diag);
    onDiagnostic?.(diag);
    throw new MacroContractError(diag);
  };

  const assertTirTypeValid = (tid: LocalTypeId, context: string): LocalTypeId => {
    const entry = typeTable.getType(tid);
    if (entry?.tag === TY_BOX) {
      return throwContractError(TSS0016, `Macro cannot construct or reference internal TY_BOX type in ${context}`);
    }
    const check = typeTable.checkTypeInModel(tid, { stage: "tir", isExplicitTypeSyntax: false });
    if (!check.ok) {
      return throwContractError(TSS0016, `Illegal macro type in ${context} (${check.code}): ${check.reason}`);
    }
    return tid;
  };

  const validateInternCandidate = (buildOnTable: (tbl: TypeTable) => LocalTypeId): LocalTypeId => {
    // A refused type (TY_BOX, a tuple with a rest element in the middle) must not stay in the module's TypeTable
    return typeTable.internIf(() => buildOnTable(typeTable), (id) => {
      if (typeTable.getType(id)?.tag === TY_BOX) {
        throwContractError(TSS0016, "Macro is forbidden from interning internal capture-box type TY_BOX");
      }
      const res = typeTable.checkTypeInModel(id, { stage: "tir", isExplicitTypeSyntax: false });
      if (!res.ok) throwContractError(TSS0016, `Macro type violates the type model (${res.code}): ${res.reason}`);
    });
  };

  const assertDefRefValid = (ref: DefRef, allowZero: boolean, context: string): void => {
    if (ref === NO_DEF) {
      if (allowZero) return;
      throwContractError(TSS0015, `${context} requires a non-zero valid DefRef`);
    }
    if (!isValidDef(work, ref)) {
      throwContractError(TSS0015, `${context} references out-of-bounds DefRef ${ref}`);
    }
  };

  const assertLocalDefRefValid = (ref: DefRef, allowZero: boolean, context: string): void => {
    if (ref === NO_DEF) {
      if (allowZero) return;
      throwContractError(TSS0015, `${context} requires a valid local declaration DefRef`);
    }
    if (!isValidLocalDef(work, ref)) {
      throwContractError(TSS0015, `${context} requires a local SEC_DECLS DefRef, got ${ref}`);
    }
  };

  const runInMacroContext = <T>(fn: () => T): T =>
    work.withOrigin(activeOrigin, () => work.withExpansion(expansionId, fn));

  // ---- TirReader ----
  const sliceNodes = (id: NodeId, kind: TirNodeKind): NodeId[] => {
    work.at(id, kind);
    const out: NodeId[] = [];
    for (let i = 0, n = readSliceLen(work, id); i < n; i++) out.push(readSliceAt(work, id, i));
    return out;
  };
  const callTypeArgs = (id: NodeId): LocalTypeId[] => {
    const out: LocalTypeId[] = [];
    for (let i = 0, n = readCallTypeArgCount(work, id); i < n; i++) out.push(readCallTypeArgAt(work, id, i));
    return out;
  };
  const reader: TirReader = {
    moduleKey: work.moduleKey,
    ...(opts.filePath !== undefined ? { filePath: opts.filePath } : {}),
    roots(): readonly NodeId[] {
      const raw = work.roots;
      const out: NodeId[] = [];
      for (let i = 0; i < raw.length; i++) out.push(asNodeId(raw[i]!));
      return out;
    },
    kindOf(id: NodeId): TirNodeKind | typeof NK_NONE {
      const k = work.kindOf(id);
      if (k === NK_NONE || !isAllowedInTir(k)) return NK_NONE;
      return k as TirNodeKind;
    },
    is<K extends TirNodeKind>(id: NodeId, kind: K): boolean {
      return work.is(id, kind);
    },
    at<K extends TirNodeKind>(id: NodeId, kind: K): NodeOf<K> {
      if ((schemaOf(kind).stageMask & ALLOW_TIR) === 0) {
        throw new TypeError(`Kind ${schemaOf(kind).name} is not an ALLOW_TIR node`);
      }
      return work.at(id, kind);
    },
    flagsOf(id: NodeId): number {
      return reader.kindOf(id) === NK_NONE ? 0 : work.flagsOf(id);
    },
    typeOf(id: NodeId): LocalTypeId {
      return reader.kindOf(id) === NK_NONE ? NO_TYPE : work.typeOf(id);
    },
    posOf: (id) => work.posOf(id),
    originOf: (id) => work.originOf(id),
    expansionOf: (id) => work.expansionOf(id),
    forEachChild(id: NodeId, cb: (child: NodeId) => void): void {
      if (reader.kindOf(id) === NK_NONE) return;
      forEachChild(work, id, (child) => {
        if (reader.kindOf(child) !== NK_NONE) cb(child);
      });
    },
    childrenOf(id: NodeId): readonly NodeId[] {
      const list: NodeId[] = [];
      reader.forEachChild(id, (c) => list.push(c));
      return list;
    },
    getString: (id) => work.strings.get(id),
    readNum: (id) => readLitNum(work, work.at(id, HK_LIT_NUM)),
    readBigInt: (id) => readLitBigInt(work, work.at(id, HK_LIT_BIGINT)),
    readStr: (id) => readLitStr(work, work.at(id, HK_LIT_STR)),
    readBool: (id) => readLitBool(work, work.at(id, HK_LIT_BOOL)),
    readIdent(id: NodeOf<typeof TK_IDENT>): IdentView {
      work.at(id, TK_IDENT);
      const binding = asBindingId(work.slotA(id));
      const rawNameId = asStrId(work.slotB(id));
      const name = rawNameId !== NO_STR ? work.strings.get(rawNameId) : work.getBind(binding).name;
      return { binding, nameId: rawNameId, name };
    },
    readProp(id: NodeOf<typeof HK_PROP | typeof TK_OPT_PROP>): PropAccessView {
      const k = work.kindOf(id);
      if (k !== HK_PROP && k !== TK_OPT_PROP) {
        throw new TypeError(`Expected HK_PROP or TK_OPT_PROP at #${id}`);
      }
      const nameId = readPropNameId(work, id);
      return {
        object: readPropObject(work, id),
        nameId,
        name: work.strings.get(nameId),
      };
    },
    readCallee(id: NodeOf<typeof TK_CALL | typeof TK_OPT_CALL | typeof TK_NEW | typeof TK_TAGGED_TEMPLATE>): ExprId {
      const k = work.kindOf(id);
      if (k !== TK_CALL && k !== TK_OPT_CALL && k !== TK_NEW && k !== TK_TAGGED_TEMPLATE) {
        throw new TypeError(`Expected call/new/tagged-template node at #${id}`);
      }
      return asExprId(work.slotA(id));
    },
    readCallArgs(id): readonly ExprId[] {
      const n = readCallArgCount(work, id);
      const out: ExprId[] = [];
      for (let i = 0; i < n; i++) out.push(readCallArgAt(work, id, i));
      return out;
    },
    readCallTypeArgs: callTypeArgs,
    readJsxElement(id): JsxElementView {
      work.at(id, TK_JSX_ELEM);
      const attrs: NodeId[] = [];
      const children: ExprId[] = [];
      const n = readCallArgCount(work, id);
      for (let i = 0; i < n; i++) {
        const arg = readCallArgAt(work, id, i);
        if (work.is(arg, TK_JSX_ATTR) || work.is(arg, TK_JSX_SPREAD)) attrs.push(arg);
        else children.push(arg);
      }
      return { tag: asExprId(work.slotA(id)), attrs, children, typeArgs: callTypeArgs(id) };
    },
    readJsxChildren(id): readonly ExprId[] {
      work.at(id, TK_JSX_FRAG);
      const out: ExprId[] = [];
      for (let i = 0; i < readHeadSliceLen(work, id); i++) out.push(asExprId(readHeadSliceAt(work, id, i)));
      return out;
    },
    readJsxAttr(id): JsxAttrView {
      work.at(id, TK_JSX_ATTR);
      const nameId = asStrId(work.slotB(id));
      return { nameId, name: work.strings.get(nameId), value: asExprId(work.slotA(id)) };
    },
    readJsxSpread(id): ExprId {
      work.at(id, TK_JSX_SPREAD);
      return asExprId(work.slotA(id));
    },
    readDecorator(id): DecoratorView {
      work.at(id, TK_DECORATOR);
      const member = asDefRef(work.slotB(id));
      if (!isValidLocalDef(work, member)) {
        throw new TypeError(`TK_DECORATOR #${id}: member DefRef ${member} is not a local declaration`);
      }
      const decl = work.getDecl(defRefIndex(member));
      const classIdx = decl.ownerDecl;
      const classRef = classIdx >= 0 ? makeLocalDefRef(classIdx) : NO_DEF;
      const classType = classIdx >= 0 ? work.getDecl(classIdx).typeId : NO_TYPE;
      const memberName = decl.name;
      const isStatic = (decl.flags & DECL_FLAG_STATIC) !== 0;
      const isAsync = (decl.flags & DECL_FLAG_ASYNC) !== 0;
      const isGenerator = (decl.flags & DECL_FLAG_GENERATOR) !== 0;
      const candidateStorageName = storageFieldName(memberName);
      let storageField: DefRef = NO_DEF;
      let getter: DefRef = NO_DEF;
      let setter: DefRef = NO_DEF;
      if (classIdx >= 0) {
        for (let i = 0; i < work.declCount; i++) {
          const d = work.getDecl(i);
          if (d.ownerDecl !== classIdx || ((d.flags & DECL_FLAG_STATIC) !== 0) !== isStatic) continue;
          if (d.kind === DECL_FIELD && d.name === candidateStorageName && (d.flags & DECL_FLAG_HIDDEN) !== 0) {
            storageField = makeLocalDefRef(i);
          } else if (d.kind === DECL_GETTER && d.name === memberName) {
            getter = makeLocalDefRef(i);
          } else if (d.kind === DECL_SETTER && d.name === memberName) {
            setter = makeLocalDefRef(i);
          }
        }
      }
      const getterFn = getter !== NO_DEF ? work.getDecl(defRefIndex(getter)).bodyNode : NO_NODE;
      const getterBody =
        getterFn !== NO_NODE && work.is(getterFn, TK_FN_EXPR) && readHeadSliceLen(work, getterFn) > 0
          ? readHeadSliceAt(work, getterFn, 0)
          : NO_NODE;
      const setterFn = setter !== NO_DEF ? work.getDecl(defRefIndex(setter)).bodyNode : NO_NODE;
      const setterBody =
        setterFn !== NO_NODE && work.is(setterFn, TK_FN_EXPR) && readHeadSliceLen(work, setterFn) > 0
          ? readHeadSliceAt(work, setterFn, 0)
          : NO_NODE;
      let setterParam: BindingId = NO_BIND;
      if (setterFn !== NO_NODE && work.is(setterFn, TK_FN_EXPR) && readHeadSliceLen(work, setterFn) > 1) {
        const pNode = readHeadSliceAt(work, setterFn, 1);
        if (work.is(pNode, TK_IDENT)) setterParam = asBindingId(work.slotA(pNode));
      }
      const storageProp =
        storageField !== NO_DEF ? findStoragePropNode(work, classRef, candidateStorageName, isStatic) : NO_NODE;
      const storageInit = storageProp !== NO_NODE ? asExprId(work.slotA(storageProp)) : (NO_NODE as ExprId);

      const memberKind: DecoratorView["memberKind"] =
        decl.kind === DECL_METHOD ? "method"
        : decl.kind === DECL_FIELD ? "field"
        : (decl.flags & DECL_FLAG_AUTO_ACCESSOR) !== 0 ? "accessor"
        : decl.kind === DECL_SETTER ? "setter" : "getter";

      const firstSig = (fnTypeId: LocalTypeId): FuncSig<LocalTypeId> | undefined => {
        const entry = typeTable.getType(fnTypeId);
        return entry?.tag === TY_FUNC ? entry.signatures[0] : undefined;
      };
      const firstSigReturn = (fnTypeId: LocalTypeId): LocalTypeId => firstSig(fnTypeId)?.returnType ?? NO_TYPE;
      const valueType =
        memberKind === "setter" ? firstSig(decl.typeId)?.params[0]?.type ?? NO_TYPE
        : memberKind === "accessor" || memberKind === "getter" ? firstSigReturn(decl.typeId)
        : decl.typeId;
      const methodBody =
        decl.kind === DECL_METHOD &&
        decl.bodyNode !== NO_NODE &&
        work.is(decl.bodyNode, TK_FN_EXPR) &&
        readHeadSliceLen(work, decl.bodyNode) > 0
          ? readHeadSliceAt(work, decl.bodyNode, 0)
          : NO_NODE;
      const methodReturnType = decl.kind === DECL_METHOD ? firstSigReturn(decl.typeId) : NO_TYPE;

      return {
        expr: asExprId(work.slotA(id)),
        member,
        memberName,
        memberKind,
        isStatic,
        isAsync,
        isGenerator,
        classRef,
        classType,
        valueType,
        storageField,
        storageName: candidateStorageName,
        storageProp,
        storageInit,
        getter,
        getterFn,
        getterBody,
        setter,
        setterFn,
        setterBody,
        setterParam,
        methodBody,
        methodReturnType,
      };
    },
    readUnary(id): UnaryView {
      work.at(id, HK_UNARY);
      return { op: work.slotB(id), operand: asExprId(work.slotA(id)) };
    },
    readBinary(id): BinaryView {
      const k = work.kindOf(id);
      if (k !== HK_BINARY && k !== HK_LOGICAL && k !== TK_ASSIGN && k !== TK_ASSIGN_LOGICAL) {
        throw new TypeError(`Expected binary/logical/assign node at #${id}`);
      }
      return { op: work.flagsOf(id), left: asExprId(work.slotA(id)), right: asExprId(work.slotB(id)) };
    },
    readCond(id): CondView {
      work.at(id, HK_COND);
      return { test: asExprId(work.slotA(id)), whenTrue: readCondThen(work, id), whenFalse: readCondElse(work, id) };
    },
    readElem(id): ElemAccessView {
      const k = work.kindOf(id);
      if (k !== HK_ELEM && k !== TK_OPT_ELEM) throw new TypeError(`Expected HK_ELEM or TK_OPT_ELEM at #${id}`);
      return { object: asExprId(work.slotA(id)), index: asExprId(work.slotB(id)) };
    },
    readArrayElems: (id) => sliceNodes(id, HK_ARRAY_LIT),
    readObjectProps: (id) => sliceNodes(id, HK_OBJECT_LIT),
    readObjProp(id): ObjPropView {
      const k = work.kindOf(id);
      if (k !== HK_OBJ_PROP && k !== TK_OBJ_SHORTHAND) {
        throw new TypeError(`Expected HK_OBJ_PROP or TK_OBJ_SHORTHAND at #${id}`);
      }
      const keyId = asStrId(work.slotB(id));
      return { key: work.strings.get(keyId), keyId, value: asExprId(work.slotA(id)), shorthand: k === TK_OBJ_SHORTHAND };
    },
    readNoSubTemplate(id): string {
      work.at(id, TK_NO_SUB_TEMPLATE);
      return work.strings.get(asStrId(work.slotA(id)));
    },
    readTemplateParts: (id) => sliceNodes(id, TK_TEMPLATE),
    readTypeAssert(id): ExprId {
      work.at(id, TK_TYPE_ASSERT);
      return asExprId(work.slotA(id));
    },
    readSpread(id): ExprId {
      const k = work.kindOf(id);
      if (k !== TK_SPREAD && k !== TK_OBJ_SPREAD && k !== TK_JSX_SPREAD) {
        throw new TypeError(`Expected spread node at #${id}`);
      }
      return asExprId(work.slotA(id));
    },
    readArrowFn(id): ArrowFnView {
      const k = work.kindOf(id);
      if (k !== TK_ARROW_FN && k !== TK_FN_EXPR && k !== TK_FUNC_DECL) throw new TypeError(`Expected a function node at #${id}`);
      const len = readHeadSliceLen(work, id);
      const body = len > 0 ? readHeadSliceAt(work, id, 0) : NO_NODE;
      const params: NodeId[] = [];
      for (let i = 1; i < len; i++) params.push(readHeadSliceAt(work, id, i));
      return { params, body, isAsync: (work.flagsOf(id) & FLAG_FN_ASYNC) !== 0 };
    },
    readBlockStmts: (id) => sliceNodes(id, HK_BLOCK),
    readIf(id): IfStmtView {
      work.at(id, HK_IF);
      return {
        test: asExprId(work.slotA(id)),
        thenStmt: asNodeId(readStructSlot(work, id, 0)),
        elseStmt: asNodeId(readStructSlot(work, id, 1)),
      };
    },
    capturedBy: (fn) => captured(work, fn),
    readReturn(id): ExprId {
      work.at(id, HK_RETURN);
      return asExprId(work.slotA(id));
    },
    readVarStmt(id): VarStmtView {
      work.at(id, TK_VAR_STMT);
      const kind = work.flagsOf(id);
      const target = asNodeId(work.slotA(id));
      const init = asExprId(work.slotB(id));
      if (work.is(target, TK_IDENT)) {
        const iv = reader.readIdent(target);
        return { kind, decls: [{ binding: iv.binding, name: iv.name, init, hasPattern: false }], target };
      }
      return { kind, decls: [{ binding: NO_BIND, name: "", init, hasPattern: true }], target };
    },
    readObjectPattern(id): ObjectPatternView {
      work.at(id, TK_PAT_OBJECT);
      const props: PatPropView[] = [];
      let rest: NodeId = NO_NODE;
      for (let i = 0; i < readSliceLen(work, id); i++) {
        const p = readSliceAt(work, id, i);
        work.at(p, TK_PAT_PROP);
        const target = asNodeId(readStructSlot(work, p, 0));
        if ((work.flagsOf(p) & FLAG_PAT_REST) !== 0) { rest = target; continue; }
        const computedKey = asExprId(readStructSlot(work, p, 2));
        const key = computedKey === NO_NODE ? work.strings.get(asStrId(work.slotA(p))) : "";
        props.push({ key, computedKey, target, init: asExprId(readStructSlot(work, p, 1)) });
      }
      return { props, rest };
    },
    readImportMeta(index): ImportMetaView | undefined {
      return opts.readImportMeta?.(index);
    },
    resolveTargetDef(expr): DefKey | undefined {
      const canon = (d: DefKey): DefKey => (resolver?.canonicalDefKey !== undefined ? resolver.canonicalDefKey(d) : d);
      if (work.is(expr, TK_IDENT)) {
        const iv = reader.readIdent(expr);
        if (iv.binding === NO_BIND) return undefined;
        const bind = work.getBind(iv.binding);
        const bk = bind.kindAndFlags & 0xff;
        if (bk === BIND_IMPORT && isImportDefRef(asDefRef(bind.ownerOrDef))) {
          const row = defRefIndex(asDefRef(bind.ownerOrDef));
          return resolver?.importTarget?.(row) ?? canon(work.getImport(row).defKey);
        }
        if (isLocalDefRef(asDefRef(bind.ownerOrDef))) {
          return canon(work.resolveDefKey(asDefRef(bind.ownerOrDef)));
        }
        return undefined;
      }
      if (work.is(expr, HK_PROP)) {
        const pv = reader.readProp(expr);
        if (!work.is(pv.object, TK_IDENT)) return undefined;
        const iv = reader.readIdent(pv.object);
        if (iv.binding === NO_BIND) return undefined;
        const bind = work.getBind(iv.binding);
        if ((bind.kindAndFlags & 0xff) === BIND_IMPORT && isImportDefRef(asDefRef(bind.ownerOrDef))) {
          const imp = work.getImport(defRefIndex(asDefRef(bind.ownerOrDef)));
          if (imp.kind === IMP_NAMESPACE) return canon(makeDefKey(imp.moduleKey, pv.name));
        }
      }
      return undefined;
    },
    bindCount: () => work.bindCount,
    isExported(id: BindingId): boolean {
      const ref = work.getBind(id).ownerOrDef;
      for (let i = 0; i < work.exportCount; i++) if (work.getExport(i).targetDef === ref) return ref !== 0;
      return false;
    },
    importIndexOf(id: BindingId): number {
      const bind = work.getBind(id);
      const ref = asDefRef(bind.ownerOrDef);
      return (bind.kindAndFlags & 0xff) === BIND_IMPORT && isImportDefRef(ref) ? defRefIndex(ref) : -1;
    },
    getBind: (id) => work.getBind(id),
    importCount: () => work.importCount,
    getImport: (index) => work.getImport(index),
    findImportDefRef(defKey: DefKey): DefRef | undefined {
      for (let i = 0; i < work.importCount; i++) {
        // The same test as importValue: a row the source wrote holds a public export name
        if (work.getImport(i).defKey === defKey && resolver?.importNames?.(i, defKey) !== false) return makeImportDefRef(i);
      }
      return undefined;
    },
    declCount: () => work.declCount,
    getDecl: (index) => work.getDecl(index),
    findLocalDeclDefRef(declPath: string): DefRef | undefined {
      for (let i = 0; i < work.declCount; i++) {
        if (work.getDecl(i).declPath === declPath) return makeLocalDefRef(i);
      }
      return undefined;
    },
    resolveDefKey: (ref) => work.resolveDefKey(ref),
  };

  // ---- TirEditor: createTirBuilder without its `work`, with the macro checks and the ExpansionId added ----
  const rawBuilder = createTirBuilder(work);

  // A literal class (checker/tir/objects.ts writes the same shape for a source literal): DECL_CLASS with
  // DECL_FLAG_LITERAL, one enumerable DECL_FIELD per data property (a constructor parameter, `this.k = k`) and
  // DECL_GETTER / DECL_SETTER per accessor (an HK_OBJ_ACCESSOR member), SEC_DECLS in key order; the TK_CLASS_DECL goes to
  // the module roots and the literal is `new $obj(v1, …)`. Member bodies stand where the literal stands (t6: captures).
  const literalPath = (props: readonly MacroObjectMember[]): string =>
    literalClassPath(opts.project?.dev ? opts.declaration : undefined, expansionId, props, path => reader.findLocalDeclDefRef(path) !== undefined);
  const literalObject = (typeId: LocalTypeId, props: readonly MacroObjectMember[], path = literalPath(props)): ExprId => {
    const target = collectPropertiesRec(typeId, new Set<LocalTypeId>());
    const typeOfMember = (name: string, fallback: LocalTypeId): LocalTypeId =>
      target.find((m) => m.sym === 0 && m.name === name)?.type ?? fallback;
    const classTy = typeTable.internClass(makeDefKey(work.moduleKey, path));
    const ref = work.addDecl(path, "$obj", DECL_CLASS, classTy, DECL_FLAG_LITERAL);
    const owner = defRefIndex(ref);
    const classBind = work.addBind("$obj", classTy, BIND_CLASS, ref as number);
    const fields: { name: string; type: LocalTypeId; value: ExprId }[] = [];
    const members: NodeId[] = [];
    for (const p of props) {
      if ("value" in p) {
        const type = typeOfMember(p.name, work.typeOf(p.value));
        work.addDecl(`${path}.${p.name}`, p.name, DECL_FIELD, type, DECL_FLAG_ENUMERABLE, NO_NODE, owner);
        fields.push({ name: p.name, type, value: p.value });
        continue;
      }
      const fallbackTy = "get" in p && p.get !== undefined ? work.typeOf(p.get) : typeTable.internUnknown();
      const memberTy = typeOfMember(p.name, fallbackTy);
      let getterFn: ExprId = asExprId(NO_NODE);
      let setterFn: ExprId = asExprId(NO_NODE);
      if ("get" in p && p.get !== undefined) {
        const fnTy = typeTable.internFunc([{ params: [], returnType: memberTy }]);
        const getter = work.addDecl(`${path}.get$${p.name}`, p.name, DECL_GETTER, fnTy, DECL_FLAG_ENUMERABLE, NO_NODE, owner);
        getterFn = rawBuilder.fnExpr(fnTy, getter, rawBuilder.block([rawBuilder.returnStmt(p.get)]));
        work.setDeclBody(getter, getterFn);
      }
      if ("set" in p && p.set !== undefined) {
        const fnTy = typeTable.internFunc([
          { params: [{ name: "v", type: memberTy }], returnType: typeTable.internPrimitive(TY_VOID) },
        ]);
        const setter = work.addDecl(`${path}.set$${p.name}`, p.name, DECL_SETTER, fnTy, DECL_FLAG_ENUMERABLE, NO_NODE, owner);
        const paramBind = work.addBind("v", memberTy, BIND_PARAM, setter as number);
        const readParam = (): ExprId => rawBuilder.ident(memberTy, paramBind, work.internStr("v"));
        const bodyNode = p.set(readParam);
        const isExpr = (schemaOf(work.kindOf(bodyNode) as TirNodeKind).category & CAT_EXPR) !== 0;
        const stmt = isExpr ? rawBuilder.exprStmt(asExprId(bodyNode)) : asStmtId(bodyNode);
        setterFn = rawBuilder.fnExpr(fnTy, setter, rawBuilder.block([stmt]), [readParam()]);
        work.setDeclBody(setter, setterFn);
      }
      members.push(rawBuilder.objAccessor(work.internStr(p.name), getterFn, setterFn));
    }
    const ctorTy = typeTable.internFunc([{ params: fields.map((f) => ({ name: f.name, type: f.type })), returnType: classTy }]);
    const ctorRef = work.addDecl(`${path}.constructor`, "constructor", DECL_CTOR, ctorTy, 0, NO_NODE, owner);
    const binds = fields.map((f) => work.addBind(f.name, f.type, BIND_PARAM, ctorRef as number));
    const read = (i: number): ExprId => rawBuilder.ident(fields[i]!.type, binds[i]!, work.internStr(fields[i]!.name));
    const assigns = fields.map((f, i) =>
      rawBuilder.exprStmt(
        rawBuilder.assign(f.type, AOP_ASSIGN, rawBuilder.prop(f.type, rawBuilder.thisExpr(classTy), work.internStr(f.name)), read(i)),
      ),
    );
    const ctor = rawBuilder.fnExpr(ctorTy, ctorRef, rawBuilder.block(assigns), fields.map((_, i) => read(i)));
    work.setDeclBody(ctorRef, ctor);
    work.addRoot(emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, ref as number, [NO_NODE, ctor, ...members]));
    return rawBuilder.newExpr(classTy, rawBuilder.ident(classTy, classBind, work.internStr("$obj")), fields.map((f) => f.value));
  };

  const typed = <R>(name: string, type: LocalTypeId, create: () => R, targs?: ArrayLike<LocalTypeId>): R => {
    assertTirTypeValid(type, name);
    if (targs) for (let i = 0; i < targs.length; i++) assertTirTypeValid(targs[i]!, `${name}.targs[${i}]`);
    return runInMacroContext(create);
  };

  /** The local name of import row `ref`, added when the module has none. */
  const bindingOfImport = (ref: DefRef): BindingId => {
    for (let b = 1; b <= work.bindCount; b++) {
      const bId = asBindingId(b);
      const rec = work.getBind(bId);
      if ((rec.kindAndFlags & 0xff) === BIND_IMPORT && rec.ownerOrDef === (ref as number)) return bId;
    }
    const imp = work.getImport(defRefIndex(ref));
    return work.addBind(imp.declPath, imp.localTypeId, BIND_IMPORT, ref as number);
  };
  const editor: TirEditor = {
    internStr(text) {
      return work.internStr(text);
    },
    withOrigin<T>(originNode: NodeId, fn: () => T): T {
      const prev = activeOrigin;
      activeOrigin = originNode !== NO_NODE ? originNode : site;
      try {
        return fn();
      } finally {
        activeOrigin = prev;
      }
    },
    resolveAllowedDefRef(defKey: DefKey): DefRef {
      const parts = splitDefKey(defKey);
      if (parts.moduleKey === work.moduleKey) {
        const local = reader.findLocalDeclDefRef(parts.declPath);
        if (local === undefined) {
          return throwContractError(TSS0015, `Local declaration "${defKey}" does not exist in module "${work.moduleKey}"`);
        }
        return local;
      }
      const imported = reader.findImportDefRef(defKey);
      if (imported === undefined) {
        return throwContractError(
          TSS0015,
          `Macro cannot reference unimported external symbol "${defKey}" outside SEC_IMPORTS`,
        );
      }
      return imported;
    },
    requireImportedBinding(defKey: DefKey): BindingId {
      const impRef = editor.resolveAllowedDefRef(defKey);
      if (!isImportDefRef(impRef)) {
        return throwContractError(TSS0015, `Symbol "${defKey}" is not an external import`);
      }
      return bindingOfImport(impRef);
    },
    addLocalBind(name, typeId, kind = BIND_LET, ownerOrDef = NO_DEF): BindingId {
      if (typeId !== NO_TYPE) assertTirTypeValid(typeId, `addLocalBind("${name}")`);
      if (ownerOrDef !== NO_DEF) assertDefRefValid(ownerOrDef, true, `addLocalBind("${name}").ownerOrDef`);
      return work.addBind(name, typeId, kind, ownerOrDef as number);
    },
    addPrivateFuncDecl(name, sigTypeId, body, params = [], flags = 0): PrivateFuncDeclResult {
      assertTirTypeValid(sigTypeId, `addPrivateFuncDecl("${name}")`);
      let declPath = name;
      let suffix = 0;
      while (reader.findLocalDeclDefRef(declPath) !== undefined) {
        suffix++;
        declPath = `${name}$macro${expansionId}_${suffix}`;
      }
      const defRef = work.addDecl(declPath, name, DECL_FUNC, sigTypeId, flags, body);
      edited = true;
      const bindingId = work.addBind(name, sigTypeId, BIND_FUNC, defRef as number);
      const declNode = runInMacroContext(() => rawBuilder.funcDecl(defRef, body, params, flags));
      return { defRef, bindingId, declNode };
    },
    declareFunction(name, params, result): GeneratedFunction {
      const sig = typeTable.internFunc([{ params, returnType: result }]);
      let path = name;
      for (let n = 2; reader.findLocalDeclDefRef(path) !== undefined; n++) path = `${name}$${n}`;
      const ref = work.addDecl(path, path, DECL_FUNC, sig), bind = work.addBind(path, sig, BIND_FUNC, ref as number);
      edited = true;
      return {
        call: (args) => runInMacroContext(() => rawBuilder.call(result, rawBuilder.ident(sig, bind, work.internStr(path)), args)),
        define: (body) => {
          const binds = params.map((p) => work.addBind(p.name, p.type, BIND_PARAM, ref as number));
          const read = (i: number): ExprId => rawBuilder.ident(params[i]!.type, binds[i]!, work.internStr(params[i]!.name));
          const block = runInMacroContext(() => rawBuilder.block(body((i) => runInMacroContext(() => read(i)))));
          work.setDeclBody(ref, block);
          work.addRoot(runInMacroContext(() => rawBuilder.funcDecl(ref, block, params.map((_, i) => read(i)))));
        },
      };
    },
    catchError(name, body): NodeId {
      const unknown = typeTable.internUnknown(), bind = work.addBind(name, unknown, BIND_CATCH);
      return runInMacroContext(() => rawBuilder.catchClause(bind, NO_NODE,
        rawBuilder.block(body(() => runInMacroContext(() => rawBuilder.ident(unknown, bind, work.internStr(name)))))));
    },
    replaceSiteWith(replacement: NodeId): void {
      if (finalize) throwContractError(TSS0015, "replaceSiteWith: a finalize context has no site");
      editor.replaceNode(site, replacement);
    },
    copyNode: (node) => runInMacroContext(() => cloneHirSubtree(work, node)),
    moveNode(target: NodeId): NodeId {
      const kind = work.kindOf(target);
      if (kind === NK_NONE) {
        return throwContractError(TSS0014, `Cannot moveNode on freed node #${target}`, target);
      }
      const flags = work.flagsOf(target);
      const ty = work.typeOf(target);
      const a = work.slotA(target);
      const b = work.slotB(target);
      const pos = work.posOf(target);
      const orig = work.originOf(target);
      const exp = work.expansionOf(target);
      const movedExp = exp !== NO_EXPANSION ? exp : expansionId;
      edited = true;
      const moved = work.withPosOrigin(pos, orig, () =>
        work.withExpansion(movedExp, () => work.allocNode(kind, flags, ty, a, b)),
      );
      work.setKindFlags(target, HK_LIT_UNDEF, 0);
      work.setType(target, NO_TYPE);
      work.setSlotA(target, 0);
      work.setSlotB(target, 0);
      return moved;
    },
    jsxElem(typeId, tag, attrs, children, targs = []): ExprId {
      assertTirTypeValid(typeId, "jsxElem");
      if (moduleJsxFactory === NO_DEF) {
        return throwContractError(TSS0015, "jsxElem: module has no jsx-runtime factory DefRef");
      }
      const args: ExprId[] = [];
      for (let i = 0; i < attrs.length; i++) args.push(asExprId(attrs[i]!));
      for (let i = 0; i < children.length; i++) args.push(children[i]!);
      return runInMacroContext(() =>
        asExprId(emitCallRecv(work, TK_JSX_ELEM, typeId, tag, moduleJsxFactory as number, args, targs)),
      );
    },
    importValue(defKey: DefKey): BindingId {
      // A row the source wrote holds a public export name, which may be the path of another declaration there
      for (let i = 0; i < work.importCount; i++) {
        const row = work.getImport(i);
        if (row.kind === IMP_TYPE) continue; // erased: it neither holds a value nor evaluates the module
        if (row.defKey === defKey && resolver?.importNames?.(i, defKey) !== false) return bindingOfImport(makeImportDefRef(i));
      }
      const { moduleKey, declPath } = splitDefKey(defKey);
      let edge = false;
      for (let i = 0; i < work.importCount && !edge; i++) {
        const row = work.getImport(i);
        edge = row.moduleKey === moduleKey && row.kind !== IMP_TYPE;
      }
      const allowed = edge || finalize || opts.ofLibrary === true || resolver?.canImportModule?.(moduleKey) === true;
      if (moduleKey === work.moduleKey || !allowed) {
        return throwContractError(TSS0015, `importValue("${defKey}"): "${work.moduleKey}" does not import module "${moduleKey}"`);
      }
      const decl = types.lookupDecl(defKey);
      if (decl === undefined) return throwContractError(TSS0015, `importValue("${defKey}"): no such declaration`);
      const kind = decl.kind === DECL_FUNC ? IMP_FUNC : decl.kind === DECL_CLASS ? IMP_CLASS : IMP_VALUE;
      return bindingOfImport(work.appendImport(moduleKey, declPath, kind, decl.localTypeId));
    },
    callDef(defKey, args, typeArgs = [], resultType): ExprId {
      const bind = editor.importValue(defKey);
      const fnTy = work.getBind(bind).typeId;
      const fn = typeTable.getType(fnTy);
      // a generic declaration gives what its return type is at these type arguments
      const sig = fn?.tag === TY_FUNC ? fn.signatures[0] : undefined;
      const instantiated = (): LocalTypeId | undefined => {
        if (!sig || !typeArgs.length) return sig?.returnType;
        const byId = new Map<LocalTypeId, LocalTypeId>(), byKey = new Map<string, LocalTypeId>();
        return runInMacroContext(() => bindTypeArguments(typeTable, sig.typeParams, Array.from(typeArgs), byId, byKey)
          ? substituteLocalType(typeTable, sig.returnType, byId, byKey) : undefined);
      };
      const ret = resultType ?? instantiated();
      if (ret === undefined) return throwContractError(TSS0016, `callDef("${defKey}"): not a function type`);
      assertTirTypeValid(ret, `callDef("${defKey}")`);
      const name = work.internStr(splitDefKey(defKey).declPath);
      return runInMacroContext(() => rawBuilder.call(ret, rawBuilder.ident(fnTy, bind, name), args, typeArgs));
    },
    withArguments(result, args, build): ExprId {
      const params = args.map((a, i) => ({ name: "arg" + i, type: work.typeOf(a) }));
      return editor.call(result, editor.closure(typeTable.internFunc([{ params, returnType: result }]), params.map((p) => p.name), build), args.map((a) => editor.moveNode(a) as ExprId));
    },
    closure(fnType, paramNames, body): ExprId {
      const fn = typeTable.getType(fnType);
      const sig = fn?.tag === TY_FUNC ? fn.signatures[0] : undefined;
      if (sig === undefined) return throwContractError(TSS0016, "closure: fnType is not a function type");
      if (paramNames.length > sig.params.length) {
        return throwContractError(TSS0016, "closure: more parameter names than the signature has");
      }
      return runInMacroContext(() => {
        const binds = paramNames.map((name, i) => work.addBind(name, sig.params[i]!.type, BIND_PARAM, 0));
        const read = (i: number): ExprId => {
          if (i < 0 || i >= binds.length) return throwContractError(TSS0015, `closure: no parameter ${i}`);
          return rawBuilder.ident(sig.params[i]!.type, binds[i]!, work.internStr(paramNames[i]!));
        };
        const value = body(read);
        return rawBuilder.arrowFn(fnType, NO_DEF, rawBuilder.block([rawBuilder.returnStmt(value)]), binds.map((_, i) => read(i)));
      });
    },
    object(typeId, props): ExprId {
      assertTirTypeValid(typeId, "object");
      const seen = new Set<string>();
      for (const p of props) {
        if (seen.has(p.name)) return throwContractError(TSS0015, `object: property "${p.name}" written twice`);
        seen.add(p.name);
      }
      const data = props.flatMap((p) => ("value" in p ? [p] : []));
      if (data.length === props.length) {
        return runInMacroContext(() =>
          rawBuilder.objectLit(typeId, data.map((p) => rawBuilder.objProp(work.internStr(p.name), p.value, work.typeOf(p.value)))),
        );
      }
      // A literal-class getter introduces a new home object. Close over
      // host-dependent expressions at the original site, before entering it.
      const needsHome = (n: NodeId): boolean => {
        const k = work.kindOf(n);
        if (k === HK_THIS || k === TK_SUPER_PROP || k === TK_PRIVATE_NAME) return true;
        if (k === TK_FN_EXPR || k === TK_FUNC_DECL || k === TK_CLASS_DECL || k === TK_CLASS_EXPR) return false;
        let found = false;
        forEachChild(work, n, child => { found ||= needsHome(child); });
        return found;
      };
      const args: ExprId[] = [];
      const params: { name: string; type: LocalTypeId }[] = [];
      // With one such getter the literal is built inside a factory: what is evaluated now (data values, which may await) is
      // passed to it, in the order written
      const home = props.some(p => "get" in p && needsHome(p.get));
      const members = props.map(p => {
        if (home && "value" in p) {
          const type = work.typeOf(p.value);
          const index = args.push(p.value) - 1;
          params.push({ name: "value" + index, type });
          return (read: (i: number) => ExprId) => ({ ...p, value: read(index) });
        }
        if (!("get" in p) || !needsHome(p.get)) return p;
        const result = work.typeOf(p.get);
        const type = typeTable.internFunc([{ params: [], returnType: result }]);
        const index = args.push(editor.closure(type, [], () => p.get)) - 1;
        params.push({ name: "get" + index, type });
        return (read: (i: number) => ExprId) => ({ ...p, get: editor.call(result, read(index), []) });
      });
      if (!args.length) return runInMacroContext(() => literalObject(typeId, props));
      const path = literalPath(props), result = typeTable.internClass(makeDefKey(work.moduleKey, path));
      const factory = typeTable.internFunc([{ params, returnType: result }]);
      return editor.call(result, editor.closure(factory, params.map(p => p.name), read =>
        literalObject(typeId, members.map(m => typeof m === "function" ? m(read) : m), path)), args);
    },
    setObjPropValue(prop: NodeOf<typeof HK_OBJ_PROP>, value: ExprId): void {
      if (!work.is(prop, HK_OBJ_PROP)) {
        throwContractError(TSS0014, `setObjPropValue: node #${prop} is not HK_OBJ_PROP`, prop);
      }
      const vk = work.kindOf(value);
      if (vk === NK_NONE || !isAllowedInTir(vk)) {
        throwContractError(TSS0014, `setObjPropValue: invalid value node #${value}`, prop);
      }
      edited ||= work.slotA(prop) !== (value as number);
      work.setSlotA(prop, value as number);
      work.setNodeExpansion(prop, expansionId);
    },
    replaceNode(target: NodeId, replacement: NodeId): void {
      if (target === replacement) {
        work.setNodeExpansion(target, expansionId);
        return;
      }
      const rKind = assertSpliceable(replacement, target);
      const rFlags = work.flagsOf(replacement);
      const rType = work.typeOf(replacement);
      const rA = work.slotA(replacement);
      const rB = work.slotB(replacement);
      edited ||= work.kindOf(target) !== rKind || work.flagsOf(target) !== rFlags || work.typeOf(target) !== rType ||
        work.slotA(target) !== rA || work.slotB(target) !== rB;
      // Make the replacement a SH_NONE without extra before it is freed: its extra slots now belong to the target
      work.setKindFlags(replacement, HK_LIT_NULL, 0);
      work.setSlotA(replacement, 0);
      work.setSlotB(replacement, 0);
      work.freeNode(replacement);
      runInMacroContext(() => {
        work.rewriteNode(target, rKind, rFlags, rType, rA, rB);
      });
    },
    replaceSliceNodes(target: NodeId, items: ArrayLike<NodeId>): void {
      for (let i = 0; i < items.length; i++) if (items[i] !== NO_NODE) assertSpliceable(items[i]!, target);
      const before = reader.childrenOf(target);
      runInMacroContext(() => {
        work.replaceSliceNodes(target, items);
        work.setNodeExpansion(target, expansionId);
      });
      const after = reader.childrenOf(target);
      edited ||= before.length !== after.length || before.some((child, i) => child !== after[i]);
    },
    appendModuleStmt(stmt: StmtId): void {
      assertSpliceable(stmt, stmt);
      work.addRoot(stmt);
      edited = true;
    },
    prologueConst(key, name, init): BindingId {
      const hit = work.prologueBinding(key);
      if (hit !== undefined) return hit;
      let declPath = name;
      for (let n = 2; reader.findLocalDeclDefRef(declPath) !== undefined; n++) declPath = `${name}$${n}`;
      const value = init();
      const ty = work.typeOf(value);
      const bind = work.addBind(declPath, ty, BIND_CONST, work.addDecl(declPath, declPath, DECL_GLOBAL, ty) as number);
      work.insertPrologueRoot(runInMacroContext(() => rawBuilder.varStmt(VAR_CONST, rawBuilder.ident(ty, bind, work.internStr(declPath)), value)));
      work.setPrologueBinding(key, bind);
      edited = true;
      return bind;
    },

    // Interning of types (refuses TY_BOX and structures outside the model)
    internType(entry) {
      if (entry.tag === TY_BOX) {
        return throwContractError(TSS0016, "Macro is forbidden from interning internal capture-box type TY_BOX");
      }
      return validateInternCandidate((tbl) => internTypeEntry(tbl, entry));
    },
    internPrimitiveType: (tag) => validateInternCandidate((tbl) => tbl.internPrimitive(tag)),
    internObjectType: (input) => validateInternCandidate((tbl) => tbl.internObject(input)),
    internArrayType: (elem, readonly = false) => validateInternCandidate((tbl) => tbl.internArray(elem, readonly)),
    internTupleType: (elements, readonly = false) => validateInternCandidate((tbl) => tbl.internTuple(elements, readonly)),
    internFuncType: (signatures) => validateInternCandidate((tbl) => tbl.internFunc(signatures)),
    internUnionType: (members) => validateInternCandidate((tbl) => tbl.internUnion(members)),
    internIntersectionType: (members) => validateInternCandidate((tbl) => tbl.internIntersection(members)),

    // Nodes that TIR may have (each gets the macro's ExpansionId and the origin and position of the call)
    litNum: (typeId, value) => typed("litNum", typeId, () => rawBuilder.litNum(typeId, value)),
    litNumBits: (typeId, lo, hi) => typed("litNumBits", typeId, () => rawBuilder.litNumBits(typeId, lo, hi)),
    litBigInt: (typeId, value) => typed("litBigInt", typeId, () => rawBuilder.litBigInt(typeId, value)),
    litStr: (typeId, text) => typed("litStr", typeId, () => rawBuilder.litStr(typeId, text)),
    litStrId: (typeId, strId) => typed("litStrId", typeId, () => rawBuilder.litStrId(typeId, strId)),
    litBool: (typeId, value) => typed("litBool", typeId, () => rawBuilder.litBool(typeId, value)),
    litNull: (typeId) => typed("litNull", typeId, () => rawBuilder.litNull(typeId)),
    litUndef: (typeId) => typed("litUndef", typeId, () => rawBuilder.litUndef(typeId)),
    thisExpr: (typeId) => typed("thisExpr", typeId, () => rawBuilder.thisExpr(typeId)),
    unary: (typeId, op, operand) => typed("unary", typeId, () => rawBuilder.unary(typeId, op, operand)),
    binary: (typeId, op, left, right) => typed("binary", typeId, () => rawBuilder.binary(typeId, op, left, right)),
    logical: (typeId, op, left, right) => typed("logical", typeId, () => rawBuilder.logical(typeId, op, left, right)),
    cond: (typeId, test, whenTrue, whenFalse) => typed("cond", typeId, () => rawBuilder.cond(typeId, test, whenTrue, whenFalse)),
    seq: (typeId, first, second) => typed("seq", typeId, () => rawBuilder.seq(typeId, first, second)),
    prop: (typeId, obj, propStr) => typed("prop", typeId, () => rawBuilder.prop(typeId, obj, propStr)),
    elem: (typeId, obj, index) => typed("elem", typeId, () => rawBuilder.elem(typeId, obj, index)),
    arrayLit: (typeId, elems) => typed("arrayLit", typeId, () => rawBuilder.arrayLit(typeId, elems)),
    objectLit: (typeId, entries) => typed("objectLit", typeId, () => rawBuilder.objectLit(typeId, entries)),
    objProp: (keyStr, value, typeId = NO_TYPE) =>
      runInMacroContext(() => rawBuilder.objProp(keyStr, value, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "objProp"))),
    objAccessor: (keyStr, getter, setter, typeId = NO_TYPE) =>
      runInMacroContext(() =>
        rawBuilder.objAccessor(keyStr, getter, setter, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "objAccessor")),
      ),
    superCtor: (typeId, receiver, parentClassDef, args, targs = []) => {
      assertTirTypeValid(typeId, "superCtor");
      assertDefRefValid(parentClassDef, true, "superCtor.parentClassDef");
      for (let i = 0; i < targs.length; i++) assertTirTypeValid(targs[i]!, `superCtor.targs[${i}]`);
      return runInMacroContext(() => rawBuilder.superCtor(typeId, receiver, parentClassDef, args, targs));
    },
    awaitExpr: (typeId, expr) => typed("awaitExpr", typeId, () => rawBuilder.awaitExpr(typeId, expr)),
    yieldExpr: (typeId, expr, isDelegate = false) => typed("yieldExpr", typeId, () => rawBuilder.yieldExpr(typeId, expr, isDelegate)),
    block: (stmts, label = NO_STR) => runInMacroContext(() => rawBuilder.block(stmts, label)),
    exprStmt: (expr) => runInMacroContext(() => rawBuilder.exprStmt(expr)),
    ifStmt: (cond, thenStmt, elseStmt) => runInMacroContext(() => rawBuilder.ifStmt(cond, thenStmt, elseStmt)),
    switchStmt: (disc, cases, label = NO_STR) => runInMacroContext(() => rawBuilder.switchStmt(disc, cases, label)),
    caseClause: (testOrNoNode, stmts) => runInMacroContext(() => rawBuilder.caseClause(testOrNoNode, stmts)),
    tryStmt: (tryBlock, catchClause, finallyBlock) =>
      runInMacroContext(() => rawBuilder.tryStmt(tryBlock, catchClause, finallyBlock)),
    catchClause: (paramBind, paramPat, bodyBlock) =>
      runInMacroContext(() => rawBuilder.catchClause(paramBind, paramPat, bodyBlock)),
    breakStmt: (label = NO_STR) => runInMacroContext(() => rawBuilder.breakStmt(label)),
    continueStmt: (label = NO_STR) => runInMacroContext(() => rawBuilder.continueStmt(label)),
    returnStmt: (expr) => runInMacroContext(() => rawBuilder.returnStmt(expr)),
    throwStmt: (expr) => runInMacroContext(() => rawBuilder.throwStmt(expr)),

    // TIR-only nodes, without TK_CLASS_DECL and TK_CLASS_EXPR
    noSubTemplate: (typeId, cookedStr, rawStr) => typed("noSubTemplate", typeId, () => rawBuilder.noSubTemplate(typeId, cookedStr, rawStr)),
    template: (typeId, parts) => typed("template", typeId, () => rawBuilder.template(typeId, parts)),
    taggedTemplate: (typeId, tag, args, targs = []) => typed("taggedTemplate", typeId, () => rawBuilder.taggedTemplate(typeId, tag, args, targs), targs),
    regex: (typeId, patternStr, flagsStr) => typed("regex", typeId, () => rawBuilder.regex(typeId, patternStr, flagsStr)),
    ident: (typeId, binding, nameStr = NO_STR) => {
      assertTirTypeValid(typeId, "ident");
      const bIdx = binding as number;
      if (!isValidBind(work, bIdx)) {
        throwContractError(TSS0015, `ident references out-of-bounds BindingId ${bIdx}`);
      }
      return runInMacroContext(() => rawBuilder.ident(typeId, binding, nameStr));
    },
    privateName: (typeId, receiverOrNoNode, privStr) => typed("privateName", typeId, () => rawBuilder.privateName(typeId, receiverOrNoNode, privStr)),
    superProp: (typeId, receiverOrNoNode, propStr) => typed("superProp", typeId, () => rawBuilder.superProp(typeId, receiverOrNoNode, propStr)),
    deleteExpr: (typeId, target) => typed("deleteExpr", typeId, () => rawBuilder.deleteExpr(typeId, target)),
    update: (typeId, op, target, isPrefix) => typed("update", typeId, () => rawBuilder.update(typeId, op, target, isPrefix)),
    assign: (typeId, op, lhs, rhs) => typed("assign", typeId, () => rawBuilder.assign(typeId, op, lhs, rhs)),
    assignLogical: (typeId, op, lhs, rhs) => typed("assignLogical", typeId, () => rawBuilder.assignLogical(typeId, op, lhs, rhs)),
    typeAssert: (typeId, kind, expr) => typed("typeAssert", typeId, () => rawBuilder.typeAssert(typeId, kind, expr)),
    optChain: (typeId, inner) => typed("optChain", typeId, () => rawBuilder.optChain(typeId, inner)),
    optProp: (typeId, obj, propStr) => typed("optProp", typeId, () => rawBuilder.optProp(typeId, obj, propStr)),
    optElem: (typeId, obj, index) => typed("optElem", typeId, () => rawBuilder.optElem(typeId, obj, index)),
    optCall: (typeId, callee, args, targs = []) => typed("optCall", typeId, () => rawBuilder.optCall(typeId, callee, args, targs), targs),
    call: (typeId, callee, args, targs = []) => typed("call", typeId, () => rawBuilder.call(typeId, callee, args, targs), targs),
    newExpr: (typeId, callee, args, targs = []) => typed("newExpr", typeId, () => rawBuilder.newExpr(typeId, callee, args, targs), targs),
    spread: (typeId, expr) => typed("spread", typeId, () => rawBuilder.spread(typeId, expr)),
    dynamicImport: (typeId, specExpr, targetDef = NO_DEF) => {
      assertTirTypeValid(typeId, "dynamicImport");
      assertDefRefValid(targetDef, true, "dynamicImport.targetDef");
      return runInMacroContext(() => rawBuilder.dynamicImport(typeId, specExpr, targetDef));
    },
    objShorthand: (keyStr, identExpr, typeId = NO_TYPE) =>
      runInMacroContext(() =>
        rawBuilder.objShorthand(keyStr, identExpr, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "objShorthand")),
      ),
    objSpread: (expr, typeId = NO_TYPE) =>
      runInMacroContext(() => rawBuilder.objSpread(expr, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "objSpread"))),
    objMethod: (keyStr, fnExpr, typeId = NO_TYPE) =>
      runInMacroContext(() =>
        rawBuilder.objMethod(keyStr, fnExpr, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "objMethod")),
      ),
    arrowFn: (typeId, funcDef, body, params = [], flags = 0) => {
      assertTirTypeValid(typeId, "arrowFn");
      assertLocalDefRefValid(funcDef, true, "arrowFn.funcDef");
      return runInMacroContext(() => rawBuilder.arrowFn(typeId, funcDef, body, params, flags));
    },
    fnExpr: (typeId, funcDef, body, params = [], flags = 0) => {
      assertTirTypeValid(typeId, "fnExpr");
      assertLocalDefRefValid(funcDef, true, "fnExpr.funcDef");
      return runInMacroContext(() => rawBuilder.fnExpr(typeId, funcDef, body, params, flags));
    },
    patObject: (props, typeId = NO_TYPE) =>
      runInMacroContext(() => rawBuilder.patObject(props, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "patObject"))),
    patArray: (elems, typeId = NO_TYPE) =>
      runInMacroContext(() => rawBuilder.patArray(elems, typeId === NO_TYPE ? NO_TYPE : assertTirTypeValid(typeId, "patArray"))),
    patProp: (keyStr, target, defaultExpr, isRest = false) =>
      runInMacroContext(() => rawBuilder.patProp(keyStr, target, defaultExpr, isRest)),
    patElem: (targetOrNoNode, defaultExpr, isRest = false) =>
      runInMacroContext(() => rawBuilder.patElem(targetOrNoNode, defaultExpr, isRest)),
    patAssign: (target, defaultExpr) => runInMacroContext(() => rawBuilder.patAssign(target, defaultExpr)),
    varStmt: (varKind, target, init) => runInMacroContext(() => rawBuilder.varStmt(varKind, target, init)),
    whileStmt: (cond, body, label = NO_STR) => runInMacroContext(() => rawBuilder.whileStmt(cond, body, label)),
    doWhileStmt: (body, cond, label = NO_STR) => runInMacroContext(() => rawBuilder.doWhileStmt(body, cond, label)),
    forStmt: (initOr0, condOr0, updateOr0, body, label = NO_STR) =>
      runInMacroContext(() => rawBuilder.forStmt(initOr0, condOr0, updateOr0, body, label)),
    forOfStmt: (left, iterable, body, isAwait = false, label = NO_STR) =>
      runInMacroContext(() => rawBuilder.forOfStmt(left, iterable, body, isAwait, label)),
    forInStmt: (left: NodeId, obj: ExprId, body: StmtId, labelOrDict?: StrId | boolean, label: StrId = NO_STR) =>
      runInMacroContext(() => rawBuilder.forInStmt(left, obj, body, typeof labelOrDict === "number" ? labelOrDict : label)),
    labeledStmt: (label, stmt) => runInMacroContext(() => rawBuilder.labeledStmt(label, stmt)),
    funcDecl: (funcDef, body, params = [], flags = 0) => {
      assertLocalDefRefValid(funcDef, false, "funcDecl.funcDef");
      return runInMacroContext(() => rawBuilder.funcDecl(funcDef, body, params, flags));
    },
  };

  // ---- TypeQueries ----
  const collectPropertiesRec = (rawId: LocalTypeId, seen: Set<LocalTypeId>): readonly ObjectMember<LocalTypeId>[] => {
    if (rawId === NO_TYPE || seen.has(rawId)) return [];
    seen.add(rawId);
    const entry = typeTable.getType(rawId);
    if (!entry) return [];

    if (entry.tag === TY_DELAYED && entry.resolved !== NO_TYPE) {
      return collectPropertiesRec(entry.resolved, seen);
    }
    if (entry.tag === TY_OBJECT) {
      return entry.members;
    }
    if (entry.tag === TY_CLASS || entry.tag === TY_IFACE) {
      const targetMod = splitDefKey(entry.def).moduleKey;
      recordDep(targetMod);
      const resolved = resolver?.resolveNominalMembers?.(entry.def, entry.typeArgs, typeTable);
      if (resolved !== undefined) return resolved;
      const declInfo = resolver?.resolveExternalDecl?.(entry.def, typeTable);
      return declInfo?.members ?? [];
    }
    if (entry.tag === TY_POLY_THIS) {
      const targetMod = splitDefKey(entry.owner).moduleKey;
      recordDep(targetMod);
      return resolver?.resolveNominalMembers?.(entry.owner, [], typeTable) ?? [];
    }
    if (entry.tag === TY_INTERSECTION) {
      const merged: ObjectMember<LocalTypeId>[] = [];
      const seenNames = new Set<string>();
      for (const arm of entry.members) {
        for (const prop of collectPropertiesRec(arm, seen)) {
          const key = prop.sym !== 0 ? `sym:${prop.sym}` : `str:${prop.name}`;
          if (!seenNames.has(key)) {
            seenNames.add(key);
            merged.push(prop);
          }
        }
      }
      return merged;
    }
    return [];
  };

  /** What a macro may put into the module: a live node that is no class and no HIR-only node. */
  const assertSpliceable = (node: NodeId, at: NodeId): NodeKind => {
    const kind = work.kindOf(node);
    if (kind === NK_NONE) return throwContractError(TSS0014, `Cannot splice freed node #${node} at #${at}`, at);
    if (kind === TK_CLASS_DECL || kind === TK_CLASS_EXPR) return throwContractError(TSS0014, `Macro cannot splice class node ${schemaOf(kind).name}`, at);
    if (!isAllowedInTir(kind)) return throwContractError(TSS0014, `Macro cannot splice HIR-only node ${schemaOf(kind).name}`, at);
    return kind;
  };

  const types: TypeQueries = {
    getType(id: LocalTypeId): TypeEntry<LocalTypeId> | undefined {
      return typeTable.getType(id);
    },
    typeOfNode(id: NodeId): LocalTypeId {
      return reader.typeOf(id);
    },
    getPropertiesOf(id: LocalTypeId): readonly ObjectMember<LocalTypeId>[] {
      return collectPropertiesRec(id, new Set<LocalTypeId>());
    },
    isSubtypeOf(subId: LocalTypeId, supId: LocalTypeId): boolean {
      if (subId === NO_TYPE || supId === NO_TYPE) return false;
      return isSubtypeOf(resolver?.typeCtx ?? typeTable, subId, supId);
    },
    instantiateParams(fnTy, typeArgs, sigIndex, argTypes): readonly LocalTypeId[] | undefined {
      const fn = typeTable.getType(TypeTable.unwrapLocalType(typeTable, fnTy));
      const sigs = fn?.tag === TY_FUNC ? fn.signatures : fn?.tag === TY_OBJECT ? fn.callSignatures : undefined;
      if (sigs === undefined || sigs.length === 0) return undefined;
      const trySig = (sig: FuncSig<LocalTypeId>): readonly LocalTypeId[] | undefined => {
        if (typeArgs.length > sig.typeParams.length) return undefined;
        if (sig.typeParams.length === 0) return sig.params.map((p) => p.type);
        const byId = new Map<LocalTypeId, LocalTypeId>(), byKey = new Map<string, LocalTypeId>(); // detour-ok: single signature instantiation map
        return runInMacroContext(() => {
          if (typeArgs.length === 0 && argTypes !== undefined) {
            const tpIds = new Set<LocalTypeId>(), tpKeys = new Set<string>(); // detour-ok: signature type param lookup sets
            for (const tp of sig.typeParams) {
              if (tp.paramId !== NO_TYPE) {
                tpIds.add(tp.paramId);
                const tpe = typeTable.getType(tp.paramId);
                if (tpe?.tag === TY_TPARAM) tpKeys.add(`${tpe.owner}#${tpe.index}`);
              }
            }
            for (let i = 0, n = Math.min(sig.params.length, argTypes.length); i < n; i++) {
              inferTypeArgs(typeTable, sig.params[i]!.type, argTypes[i]!, tpIds, tpKeys, byId, byKey);
            }
          }
          if (!bindTypeArguments(typeTable, sig.typeParams, typeArgs, byId, byKey, argTypes !== undefined)) return undefined;
          for (const tp of sig.typeParams) {
            const actual = byId.get(tp.paramId);
            if (actual !== undefined && tp.constraint !== NO_TYPE && argTypes === undefined &&
                !isSubtypeOf(resolver?.typeCtx ?? typeTable, actual, substituteLocalType(typeTable, tp.constraint, byId, byKey))) return undefined;
          }
          return sig.params.map((p) => substituteLocalType(typeTable, p.type, byId, byKey));
        });
      };
      if (sigIndex !== undefined) return sigs[sigIndex] === undefined ? undefined : trySig(sigs[sigIndex]!);
      for (const sig of sigs) {
        const hit = trySig(sig);
        if (hit !== undefined) return hit;
      }
      return undefined;
    },
    lookupDecl(defKey: DefKey): MacroDeclView | undefined {
      const { moduleKey, declPath } = splitDefKey(defKey);
      if (moduleKey === work.moduleKey) {
        for (let i = 0; i < work.declCount; i++) {
          const d = work.getDecl(i);
          if (d.declPath === declPath) {
            return {
              defKey: makeDefKey(moduleKey, declPath),
              moduleKey,
              declPath,
              kind: d.kind,
              localTypeId: d.typeId,
            };
          }
        }
        return undefined;
      }

      // Record the module whether the declaration exists or not: otherwise adding it would not invalidate the cache
      recordDep(moduleKey);
      if (resolver?.resolveExternalDecl !== undefined) {
        const ext = resolver.resolveExternalDecl(defKey, typeTable);
        if (ext !== undefined) return ext;
      }
      for (let i = 0; i < work.importCount; i++) {
        const imp = work.getImport(i);
        if (imp.defKey === defKey) {
          return {
            defKey: imp.defKey,
            moduleKey: imp.moduleKey,
            declPath: imp.declPath,
            // the view speaks of declarations (DECL_*), the row of imports (IMP_*)
            kind: imp.kind === IMP_FUNC ? DECL_FUNC : imp.kind === IMP_CLASS ? DECL_CLASS : imp.kind === IMP_TYPE ? DECL_IFACE : DECL_GLOBAL,
            localTypeId: imp.localTypeId,
          };
        }
      }
      return undefined;
    },
    unaliased: (id) => TypeTable.unwrapLocalType(typeTable, id),
    structureOf(id: LocalTypeId): TypeEntry<LocalTypeId> | undefined {
      const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, id));
      if (entry?.tag !== TY_IFACE) return entry;
      const body = resolver?.expandIface?.(entry.def, entry.typeArgs, typeTable);
      return body === undefined ? undefined : typeTable.getType(TypeTable.unwrapLocalType(typeTable, body));
    },
    wideInteger: (id) => typeTable.wideInteger(id),
    libraryName: (defKey) => resolver?.libraryName?.(defKey),
    staticMethod: (cls, name) => resolver?.staticMethod?.(cls, name, typeTable),
    allowsUndefined: (id) => resolver?.allowsUndefined?.(id, typeTable) ?? true,
    canonicalDef: (defKey) => resolver?.canonicalDefKey?.(defKey) ?? defKey,
    keyOf: (id) => typeTable.canonKeyOf(id),
    macroDeps(): readonly ModuleKey[] {
      const list = Array.from(recordedDeps);
      list.sort(compareLex);
      return list;
    },
  };

  const session: MacroExpansionSession = {
    declaration: opts.project?.dev ? opts.declaration : undefined,
    site,
    options: opts.options,
    packageDir: opts.packageDir ?? "",
    project: opts.project ?? NO_PROJECT,
    expansionId,
    reader,
    editor,
    types,
    typeTable,
    diagnostics,
    shared<T>(key: object, init: () => T): T {
      const all = opts.shared ?? (ownShared ??= new Map<object, unknown>());
      if (!all.has(key)) all.set(key, init());
      return all.get(key) as T;
    },
    reportError(at: NodeId, message: string, code: string = TSS0011): void {
      const diag = makeContractDiag(code, at, message);
      diagnostics.push(diag);
      onDiagnostic?.(diag);
    },
    reportWarning(at: NodeId, message: string, code: MacroWarningCode = TSS0018): void {
      const diag = makeContractDiag(code, at, message, "warning");
      diagnostics.push(diag);
      onDiagnostic?.(diag);
    },
    emitCollection(namespace: string, key: string, payload: string): void {
      if (finalize) throwContractError(TSS0015, "emitCollection: finalize consumes collections, it does not add any");
      if (namespace.length === 0) throwContractError(TSS0015, "emitCollection: empty namespace");
      work.addCollection(namespace, key, payload);
    },
    getMacroDeps(): readonly ModuleKey[] {
      return types.macroDeps();
    },
    hasEdited: () => edited,
  };

  return session;
}
