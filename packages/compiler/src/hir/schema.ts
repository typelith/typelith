// The one definition of the tree: 11 physical shapes, 102 node kinds (47 TIR-only, 31 shared, 24 HIR-only), syntactic categories, stage
// masks and operator constants. Written by hand; other languages are generated from it.

import { STAGE_HIR, STAGE_TIR, type NodeId } from "./ids.ts";

// ---- 1. The 11 physical shapes ----

export const SH_NONE = 1 as const;       // a=0, b=0
export const SH_BITS64 = 2 as const;     // a=lo32, b=hi32
export const SH_SCALAR1 = 3 as const;    // a = scalar 0, b = scalar 1 or 0
export const SH_UNARY = 4 as const;      // a = child NodeId (or NO_NODE), b = scalar or 0
export const SH_BINARY = 5 as const;     // a = left NodeId (or NO_NODE), b = right NodeId (or NO_NODE)
export const SH_NODE_STR = 6 as const;   // a = child NodeId (or NO_NODE), b = StrId
export const SH_SLICE = 7 as const;      // a = start in extra, b = len; extra[a..a+len-1] are len NodeIds
export const SH_HEAD_SLICE = 8 as const; // a = head NodeId or scalar (by aIsNode), b = start in extra: [len, n0..n_{len-1}]
export const SH_CALL = 9 as const;       // a = callee NodeId or a scalar for the target (by aIsNode), b = start in extra: [argc, targc, arg0.., targ0..]
export const SH_CALL_RECV = 10 as const; // a = receiver NodeId, b = start in extra: [memberOrDef, argc, targc, arg0.., targ0..]
export const SH_STRUCT = 11 as const;    // a = head field (by aIsNode), b = start in extra: structLen slots (structNodeMask marks those that are NodeIds)

export type Shape =
  | typeof SH_NONE
  | typeof SH_BITS64
  | typeof SH_SCALAR1
  | typeof SH_UNARY
  | typeof SH_BINARY
  | typeof SH_NODE_STR
  | typeof SH_SLICE
  | typeof SH_HEAD_SLICE
  | typeof SH_CALL
  | typeof SH_CALL_RECV
  | typeof SH_STRUCT;

export const ALL_SHAPES = [
  SH_NONE,
  SH_BITS64,
  SH_SCALAR1,
  SH_UNARY,
  SH_BINARY,
  SH_NODE_STR,
  SH_SLICE,
  SH_HEAD_SLICE,
  SH_CALL,
  SH_CALL_RECV,
  SH_STRUCT,
] as const;

// ---- 2. Syntactic categories and stage masks ----

export const CAT_EXPR = 1 as const;      // 1 << 0: expression
export const CAT_STMT = 2 as const;      // 1 << 1: statement
export const CAT_PAT = 4 as const;       // 1 << 2: destructuring pattern
export const CAT_CLAUSE = 8 as const;    // 1 << 3: clause of a switch or try
export const CAT_OBJ_ENTRY = 16 as const;// 1 << 4: entry of an object literal

export type NodeCategory =
  | typeof CAT_EXPR
  | typeof CAT_STMT
  | typeof CAT_PAT
  | typeof CAT_CLAUSE
  | typeof CAT_OBJ_ENTRY;

/** May occur in TIR (47 + 31 = 78 kinds) */
export const ALLOW_TIR = STAGE_TIR;
/** May occur in HIR (31 + 24 = 55 kinds) */
export const ALLOW_HIR = STAGE_HIR;
/** Shared: may occur in both (31 kinds) */
export const ALLOW_BOTH = STAGE_TIR | STAGE_HIR;

// ---- 3. The node kinds (102 of them, 1..102; 0 is NK_NONE, a hole) ----

export const NK_NONE = 0 as const;

// TIR-only kinds (47: 32 expressions and entries, 5 patterns, 10 statements). TK_FOR_IN is 96, TK_OBJ_COMPUTED 97, JSX 98..101 and
// TK_DECORATOR 102, after the HIR kinds.
// Literals and templates (4)
export const TK_NO_SUB_TEMPLATE = 1 as const;
export const TK_TEMPLATE = 2 as const;
export const TK_TAGGED_TEMPLATE = 3 as const;
export const TK_REGEX = 4 as const;
// References (3)
export const TK_IDENT = 5 as const;
export const TK_PRIVATE_NAME = 6 as const;
export const TK_SUPER_PROP = 7 as const;
// Operators, lvalues and optional chains (9)
export const TK_DELETE = 8 as const;
export const TK_UPDATE = 9 as const;
export const TK_ASSIGN = 10 as const;
export const TK_ASSIGN_LOGICAL = 11 as const;
export const TK_TYPE_ASSERT = 12 as const;
export const TK_OPT_CHAIN = 13 as const;
export const TK_OPT_PROP = 14 as const;
export const TK_OPT_ELEM = 15 as const;
export const TK_OPT_CALL = 16 as const;
// Calls that are not classified yet, and spread (4)
export const TK_CALL = 17 as const;
export const TK_NEW = 18 as const;
export const TK_SPREAD = 19 as const;
export const TK_DYNAMIC_IMPORT = 20 as const;
// Objects, functions and classes as written (6)
export const TK_OBJ_SHORTHAND = 21 as const;
export const TK_OBJ_SPREAD = 22 as const;
export const TK_OBJ_METHOD = 23 as const;
export const TK_ARROW_FN = 24 as const;
export const TK_FN_EXPR = 25 as const;
export const TK_CLASS_EXPR = 26 as const;
// Destructuring patterns (5)
export const TK_PAT_OBJECT = 27 as const;
export const TK_PAT_ARRAY = 28 as const;
export const TK_PAT_PROP = 29 as const;
export const TK_PAT_ELEM = 30 as const;
export const TK_PAT_ASSIGN = 31 as const;
// Statements as written (8)
export const TK_VAR_STMT = 32 as const;
export const TK_WHILE = 33 as const;
export const TK_DO_WHILE = 34 as const;
export const TK_FOR = 35 as const;
export const TK_FOR_OF = 36 as const;
export const TK_LABELED = 37 as const;
export const TK_FUNC_DECL = 38 as const;
export const TK_CLASS_DECL = 39 as const;

// Shared kinds (31: 20 expressions and entries, 11 statements and clauses)
// Typed constants (6)
export const HK_LIT_NUM = 40 as const;
export const HK_LIT_BIGINT = 41 as const;
export const HK_LIT_STR = 42 as const;
export const HK_LIT_BOOL = 43 as const;
export const HK_LIT_NULL = 44 as const;
export const HK_LIT_UNDEF = 45 as const;
// Basic expressions and pure operations (6)
export const HK_THIS = 46 as const;
export const HK_UNARY = 47 as const;
export const HK_BINARY = 48 as const;
export const HK_LOGICAL = 49 as const;
export const HK_COND = 50 as const;
export const HK_SEQ = 51 as const;
// Building and reading data (6 shared kinds and an accessor that is TIR-only)
export const HK_PROP = 52 as const;
export const HK_ELEM = 53 as const;
export const HK_ARRAY_LIT = 54 as const;
export const HK_OBJECT_LIT = 55 as const;
export const HK_OBJ_PROP = 56 as const;
export const HK_OBJ_ACCESSOR = 57 as const; // TIR-only class member, consumed by t6.
export const HK_SUPER_CTOR = 58 as const;
// Suspension of coroutines (2)
export const HK_AWAIT = 59 as const;
export const HK_YIELD = 60 as const;
// Statements and clauses (11)
export const HK_BLOCK = 61 as const;
export const HK_EXPR_STMT = 62 as const;
export const HK_IF = 63 as const;
export const HK_SWITCH = 64 as const;
export const HK_CASE = 65 as const;
export const HK_TRY = 66 as const;
export const HK_CATCH = 67 as const;
export const HK_BREAK = 68 as const;
export const HK_CONTINUE = 69 as const;
export const HK_RETURN = 70 as const;
export const HK_THROW = 71 as const;

// HIR-only kinds (24: 2 statements, 22 expressions)
// Local declaration, block expression and the one loop (3)
export const HK_LET = 72 as const;
export const HK_BLOCK_EXPR = 73 as const;
export const HK_LOOP = 74 as const;
// Typed reads and writes (7)
export const HK_LOCAL_GET = 75 as const;
export const HK_LOCAL_SET = 76 as const;
export const HK_GLOBAL_GET = 77 as const;
export const HK_GLOBAL_SET = 78 as const;
export const HK_CAPTURE_GET = 79 as const;
export const HK_PROP_SET = 80 as const;
export const HK_ELEM_SET = 81 as const;
// Typed data and conversion (3)
export const HK_TUPLE_LIT = 82 as const;
export const HK_STR_JOIN = 83 as const;
export const HK_CONVERT = 84 as const;
// Typed calls and instantiation (6, all with type arguments)
export const HK_CALL_DIRECT = 85 as const;
export const HK_CALL_METHOD = 86 as const;
export const HK_CALL_CLOSURE = 87 as const;
export const HK_CALL_SUPER = 88 as const;
export const HK_NEW_DIRECT = 89 as const;
export const HK_INTRINSIC = 90 as const;
// Closures and capture boxes (4)
export const HK_CLOSURE = 91 as const;
export const HK_BOX_NEW = 92 as const;
export const HK_BOX_GET = 93 as const;
export const HK_BOX_SET = 94 as const;
// Type test (1)
/** `x instanceof C` for a statically named class C: a = x, b = the DefRef of the class. With a class value on the right it stays HK_BINARY(instanceof). */
export const HK_INSTANCEOF = 95 as const;
// TIR-only, numbered after HIR (1)
/**
 * `for (left in obj) body`: a thin syntax node shaped like TK_FOR_OF, extra = [left, obj, body].
 * t4-loops turns it into an index loop over an array of keys, with std's language item `@lang forInKeys`.
 */
export const TK_FOR_IN = 96 as const;
/**
 * An entry `{ [k]: v }` with a non-constant key: a = key expression, b = value. Only in literals whose type has a string index signature
 * and no named members (keys are in insertion order). t5-containers evaluates key and value in source order and emits `@lang setProperty`.
 */
export const TK_OBJ_COMPUTED = 97 as const;
/**
 * JSX (`jsx: react-jsx` with `jsxImportSource`): written as is after the checker typed it, for the macros of t2-macro. JSX that no macro has
 * resolved is TSS0011 at the end of t2-macro and never reaches M1. TK_JSX_ELEM: a = tag (HK_LIT_STR for an intrinsic one, else an
 * expression), extra = [jsxFactoryDef, argc, targc, attributes (TK_JSX_ATTR / TK_JSX_SPREAD)…, children (expressions; `{...xs}` is
 * TK_SPREAD)…, type arguments of the component…]; jsxFactoryDef is the DefRef of `jsx` of the implicit jsx-runtime, which triggers the
 * macro. TK_JSX_FRAG: a = jsxFactoryDef, slice = children. TK_JSX_ATTR: a = value or NO_NODE (`<X flag/>`), b = name.
 */
export const TK_JSX_ELEM = 98 as const;
export const TK_JSX_FRAG = 99 as const;
export const TK_JSX_ATTR = 100 as const;
export const TK_JSX_SPREAD = 101 as const;
/**
 * A class member's macro decorator: a module-level statement the checker writes after the module's statements,
 * a=the decorator expression (trigger resolves like a callee: identifier, namespace member or factory call),
 * b=the decorated member's local DefRef (DECL_GETTER for auto-accessors / getters, DECL_SETTER for setters, DECL_FIELD /
 * DECL_METHOD for plain fields / methods, owned by its class). ALLOW_TIR only: t2-macro dispatches it by the decorator's
 * DefRef and the macro consumes it; one left over is TSS0011 there.
 */
export const TK_DECORATOR = 102 as const;

export const MIN_NODE_KIND = 1;
export const MAX_NODE_KIND = 102;
export const NODE_KIND_COUNT = 102;

export type TirOnlyKind =
  | typeof TK_NO_SUB_TEMPLATE | typeof TK_TEMPLATE | typeof TK_TAGGED_TEMPLATE | typeof TK_REGEX
  | typeof TK_IDENT | typeof TK_PRIVATE_NAME | typeof TK_SUPER_PROP
  | typeof TK_DELETE | typeof TK_UPDATE | typeof TK_ASSIGN | typeof TK_ASSIGN_LOGICAL
  | typeof TK_TYPE_ASSERT | typeof TK_OPT_CHAIN | typeof TK_OPT_PROP | typeof TK_OPT_ELEM | typeof TK_OPT_CALL
  | typeof TK_CALL | typeof TK_NEW | typeof TK_SPREAD | typeof TK_DYNAMIC_IMPORT
  | typeof TK_OBJ_SHORTHAND | typeof TK_OBJ_SPREAD | typeof TK_OBJ_METHOD
  | typeof TK_ARROW_FN | typeof TK_FN_EXPR | typeof TK_CLASS_EXPR
  | typeof TK_PAT_OBJECT | typeof TK_PAT_ARRAY | typeof TK_PAT_PROP | typeof TK_PAT_ELEM | typeof TK_PAT_ASSIGN
  | typeof TK_VAR_STMT | typeof TK_WHILE | typeof TK_DO_WHILE | typeof TK_FOR | typeof TK_FOR_OF
  | typeof TK_LABELED | typeof TK_FUNC_DECL | typeof TK_CLASS_DECL | typeof HK_OBJ_ACCESSOR | typeof TK_FOR_IN | typeof TK_OBJ_COMPUTED
  | typeof TK_JSX_ELEM | typeof TK_JSX_FRAG | typeof TK_JSX_ATTR | typeof TK_JSX_SPREAD | typeof TK_DECORATOR;

export type SharedNodeKind =
  | typeof HK_LIT_NUM | typeof HK_LIT_BIGINT | typeof HK_LIT_STR
  | typeof HK_LIT_BOOL | typeof HK_LIT_NULL | typeof HK_LIT_UNDEF
  | typeof HK_THIS | typeof HK_UNARY | typeof HK_BINARY | typeof HK_LOGICAL | typeof HK_COND | typeof HK_SEQ
  | typeof HK_PROP | typeof HK_ELEM | typeof HK_ARRAY_LIT | typeof HK_OBJECT_LIT
  | typeof HK_OBJ_PROP | typeof HK_SUPER_CTOR
  | typeof HK_AWAIT | typeof HK_YIELD
  | typeof HK_BLOCK | typeof HK_EXPR_STMT | typeof HK_IF | typeof HK_SWITCH | typeof HK_CASE
  | typeof HK_TRY | typeof HK_CATCH | typeof HK_BREAK | typeof HK_CONTINUE | typeof HK_RETURN | typeof HK_THROW;

export type HirOnlyKind =
  | typeof HK_LET | typeof HK_BLOCK_EXPR | typeof HK_LOOP
  | typeof HK_LOCAL_GET | typeof HK_LOCAL_SET | typeof HK_GLOBAL_GET | typeof HK_GLOBAL_SET
  | typeof HK_CAPTURE_GET | typeof HK_PROP_SET | typeof HK_ELEM_SET
  | typeof HK_TUPLE_LIT | typeof HK_STR_JOIN | typeof HK_CONVERT
  | typeof HK_CALL_DIRECT | typeof HK_CALL_METHOD | typeof HK_CALL_CLOSURE
  | typeof HK_CALL_SUPER | typeof HK_NEW_DIRECT | typeof HK_INTRINSIC
  | typeof HK_CLOSURE | typeof HK_BOX_NEW | typeof HK_BOX_GET | typeof HK_BOX_SET
  | typeof HK_INSTANCEOF;

export type TirNodeKind = TirOnlyKind | SharedNodeKind;
export type NodeKind = TirOnlyKind | SharedNodeKind | HirOnlyKind;

/** The ID of a node of kind K. It is a plain NodeId: K only documents what is meant (hir/ids.ts) */
export type NodeOf<K extends NodeKind> = NodeId;

// ---- 4. Operators, conversions, kinds of variable declarations and node flags (`as const` and types, no TS enum) ----

export const UOP_POS = 1 as const;
export const UOP_NEG = 2 as const;
export const UOP_NOT = 3 as const;
export const UOP_BIT_NOT = 4 as const;
export const UOP_TYPEOF = 5 as const;
export const UOP_VOID = 6 as const;
/** `x == null` / `x != null` (the latter inside UOP_NOT): x is null or undefined, x evaluated once. Comparisons of like types without coercion are lowered to strict ones. */
export const UOP_IS_NULLISH = 7 as const;

export const UOp = {
  POS: UOP_POS,
  NEG: UOP_NEG,
  NOT: UOP_NOT,
  BIT_NOT: UOP_BIT_NOT,
  TYPEOF: UOP_TYPEOF,
  VOID: UOP_VOID,
  IS_NULLISH: UOP_IS_NULLISH,
} as const;
export type UOp = (typeof UOp)[keyof typeof UOp];

export const BOP_ADD = 1 as const;
export const BOP_SUB = 2 as const;
export const BOP_MUL = 3 as const;
export const BOP_DIV = 4 as const;
export const BOP_MOD = 5 as const;
export const BOP_EXP = 6 as const;
export const BOP_BIT_OR = 7 as const;
export const BOP_BIT_XOR = 8 as const;
export const BOP_BIT_AND = 9 as const;
export const BOP_SHL = 10 as const;
export const BOP_SHR = 11 as const;
export const BOP_USHR = 12 as const;
export const BOP_EQ = 13 as const;
export const BOP_NE = 14 as const;
export const BOP_LT = 15 as const;
export const BOP_LE = 16 as const;
export const BOP_GT = 17 as const;
export const BOP_GE = 18 as const;
export const BOP_IN = 19 as const;
export const BOP_INSTANCEOF = 20 as const;

export const BOp = {
  ADD: BOP_ADD,
  SUB: BOP_SUB,
  MUL: BOP_MUL,
  DIV: BOP_DIV,
  MOD: BOP_MOD,
  EXP: BOP_EXP,
  BIT_OR: BOP_BIT_OR,
  BIT_XOR: BOP_BIT_XOR,
  BIT_AND: BOP_BIT_AND,
  SHL: BOP_SHL,
  SHR: BOP_SHR,
  USHR: BOP_USHR,
  EQ: BOP_EQ,
  NE: BOP_NE,
  LT: BOP_LT,
  LE: BOP_LE,
  GT: BOP_GT,
  GE: BOP_GE,
  IN: BOP_IN,
  INSTANCEOF: BOP_INSTANCEOF,
} as const;
export type BOp = (typeof BOp)[keyof typeof BOp];

export const LOP_AND = 1 as const;
export const LOP_OR = 2 as const;
export const LOP_NULLISH = 3 as const;

export const LOp = {
  AND: LOP_AND,
  OR: LOP_OR,
  NULLISH: LOP_NULLISH,
} as const;
export type LOp = (typeof LOp)[keyof typeof LOp];

export const AOP_ASSIGN = 0 as const;
export const AOP_ADD = 1 as const;
export const AOP_SUB = 2 as const;
export const AOP_MUL = 3 as const;
export const AOP_DIV = 4 as const;
export const AOP_MOD = 5 as const;
export const AOP_EXP = 6 as const;
export const AOP_BIT_OR = 7 as const;
export const AOP_BIT_XOR = 8 as const;
export const AOP_BIT_AND = 9 as const;
export const AOP_SHL = 10 as const;
export const AOP_SHR = 11 as const;
export const AOP_USHR = 12 as const;

export const AssignOp = {
  ASSIGN: AOP_ASSIGN,
  ADD: AOP_ADD,
  SUB: AOP_SUB,
  MUL: AOP_MUL,
  DIV: AOP_DIV,
  MOD: AOP_MOD,
  EXP: AOP_EXP,
  BIT_OR: AOP_BIT_OR,
  BIT_XOR: AOP_BIT_XOR,
  BIT_AND: AOP_BIT_AND,
  SHL: AOP_SHL,
  SHR: AOP_SHR,
  USHR: AOP_USHR,
} as const;
export type AssignOp = (typeof AssignOp)[keyof typeof AssignOp];

export const CONV_WIDEN = 1 as const;
export const CONV_CHECK = 2 as const;
export const CONV_COERCE = 3 as const;
export const CONV_COERCE_DEFAULT = 4 as const; // ToPrimitive(default), then ToString

export const ConvKind = {
  WIDEN: CONV_WIDEN,
  CHECK: CONV_CHECK,
  COERCE: CONV_COERCE,
  COERCE_DEFAULT: CONV_COERCE_DEFAULT,
} as const;
export type ConvKind = (typeof ConvKind)[keyof typeof ConvKind];

export const VAR_LET = 1 as const;
export const VAR_CONST = 2 as const;
export const VAR_USING = 3 as const;
export const VAR_AWAIT_USING = 4 as const;

export const VarDeclKind = {
  LET: VAR_LET,
  CONST: VAR_CONST,
  USING: VAR_USING,
  AWAIT_USING: VAR_AWAIT_USING,
} as const;
export type VarDeclKind = (typeof VarDeclKind)[keyof typeof VarDeclKind];

export const UPD_INC = 1 as const;
export const UPD_DEC = 2 as const;
export const UpdateOp = { INC: UPD_INC, DEC: UPD_DEC } as const;
export type UpdateOp = (typeof UpdateOp)[keyof typeof UpdateOp];

export const ASSERT_AS = 1 as const;
export const ASSERT_ANGLE = 2 as const;
export const ASSERT_NON_NULL = 3 as const;
export const ASSERT_SATISFIES = 4 as const;
export const TypeAssertKind = {
  AS: ASSERT_AS,
  ANGLE: ASSERT_ANGLE,
  NON_NULL: ASSERT_NON_NULL,
  SATISFIES: ASSERT_SATISFIES,
} as const;
export type TypeAssertKind = (typeof TypeAssertKind)[keyof typeof TypeAssertKind];

// Node flags (the high 16 bits of w0)
export const FLAG_CONVERT_ASSERTED = 1 as const; // HK_CONVERT of kind CHECK: the source asserts the type (`as`), so all of it is tested, the length of a tuple too
export const FLAG_JOIN_EVAL_PAIR = 1 as const; // HK_STR_JOIN: evaluate both operands before converting either
export const FLAG_PROP_SET_PRIVATE = 1 as const; // HK_PROP (written by t5), HK_PROP_SET: lexical #name
export const FLAG_PROP_SET_STATIC_DATA = 4 as const; // HK_PROP target → HK_PROP_SET: writable constructor data
export const FLAG_PROP_SET_SUPER = 2 as const;   // HK_PROP_SET: super.name
export const FLAG_UPD_PREFIX = 1 as const;       // TK_UPDATE: prefix ++x / --x
export const FLAG_YIELD_DELEGATE = 1 as const;   // HK_YIELD: yield*
export const FLAG_FOR_AWAIT = 1 as const;        // TK_FOR_OF: for await
export const FLAG_OBJECT_DICT = 1 as const;      // HK_OBJECT_LIT: its own or its contextual type has a string index signature; t5 writes ext in source order
export const FLAG_PAT_REST = 1 as const;         // TK_PAT_PROP / TK_PAT_ELEM: ...rest
export const FLAG_BIGINT_STR = 1 as const;       // HK_LIT_BIGINT: beyond i64, a is the StrId of the decimal digits
export const FLAG_SELECTOR_KEY = 1 as const;     // HK_LIT_STR: used as a key of a dynamic property access or of reflection; reachability keeps members of that name
export const FLAG_TRY_TRANSPARENT = 1 as const;    // HK_TRY t4 makes of `using`: its body's declarations are the enclosing scope's
export const FLAG_TDZ_CHECK = 1 as const;        // HK_GLOBAL_GET/SET: checked for the temporal dead zone at run time (for capture boxes t6 calls std's @lang tdzHole / tdzGet instead)
export const FLAG_TDZ_EARLY = 2 as const;        // HK_GLOBAL_GET/SET, with FLAG_TDZ_CHECK: checked only because the module may be entered early (an import cycle; t6-tdz mayBeEnteredEarly). A release build sees the whole import graph and drops the check when the module is in no cycle
export const FLAG_LOOP_WHILE = 1 as const;       // HK_LOOP: from while
export const FLAG_LOOP_DO_WHILE = 2 as const;    // HK_LOOP: from do-while
export const FLAG_LOOP_FOR = 3 as const;         // HK_LOOP: from a classic for
export const FLAG_FN_ASYNC = 1 as const;         // TK_FUNC_DECL / TK_FN_EXPR / TK_ARROW_FN: async (the declaration has DECL_FLAG_ASYNC)
export const FLAG_FN_GENERATOR = 2 as const;     // TK_FUNC_DECL / TK_FN_EXPR: generator (the declaration has DECL_FLAG_GENERATOR)
export const FLAG_FN_PROTOTYPE = 4 as const;     // TK_FUNC_DECL / TK_FN_EXPR: a `function` that is not just async has its own `prototype` (the declaration has DECL_FLAG_FN_PROTOTYPE)
/** An unused call result may be dropped. Argument evaluation remains observable. */
export const FLAG_PURE_CALL = 8 as const;
export const FLAG_CALL_SPREAD = 4 as const;      // HK_CALL_CLOSURE / HK_CALL_METHOD / TK_NEW of a class value: the last argument is an array whose elements are passed one by one (arguments of indirect calls are always flat; the callee's closure adapter collects rest parameters by its own declaration)
export const FLAG_CALL_OPEN_KEY = 16 as const;   // HK_CALL_DIRECT of a native property operation (objectGetProperty / objectSet / reflectGet … of lith:internal:runtime): argument 0 is the receiver, 1 the key. reachability judges the key by fe/assemble/open-keys.ts: a literal keeps that name, a parameter is left to the call sites, anything else keeps all members of live classes
export const FLAG_CALL_THIS = 1 as const;        // HK_CALL_CLOSURE: the first argument is the receiver this_val (.call / .apply / .bind / Reflect.apply with a receiver). HK_CALL_DIRECT: the first argument is the callee's `this` (the class value for a static member that uses `this`)
export const FLAG_THIS_CLASS = 1 as const;      // HK_THIS: only its class is asked for (new.target), which there is before super(...) has returned
export const FLAG_SUPER_FRESH = 1 as const;      // HK_SUPER_CTOR: a second super(...), with `this` bound already: its result does not become `this` (SuperCall of ECMA-262 constructs first, then BindThisValue throws ReferenceError). t6-classes writes it only in the branch where `this` is bound

// ---- 5. The SCHEMA table and queries on it ----

export interface NodeSchema {
  readonly kind: NodeKind;
  readonly name: string;
  readonly shape: Shape;
  readonly category: NodeCategory;
  readonly stageMask: number;
  /** Prefix preceding the node list: length, argc/targc or member/argc/targc. */
  readonly headerWords: number;
  /** Slot a is a child NodeId */
  readonly aIsNode: boolean;
  /** > 0 for SH_STRUCT only: the number of i32 slots of extra[b .. b + structLen - 1] (2..4) */
  readonly structLen: number;
  /** For SH_STRUCT only: bit i set means that extra[b + i] is a child NodeId (NO_NODE = 0: absent), otherwise it is a scalar */
  readonly structNodeMask: number;
  /** What the slots are, for debugging and checks only */
  readonly slotDesc: string;
}

function defSchema(
  kind: NodeKind,
  name: string,
  shape: Shape,
  category: NodeCategory,
  stageMask: number,
  aIsNode = false,
  structLen = 0,
  structNodeMask = 0,
  slotDesc = "",
): NodeSchema {
  const headerWords = shape === SH_CALL_RECV ? 3 : shape === SH_CALL ? 2 : shape === SH_HEAD_SLICE ? 1 : 0;
  return { kind, name, shape, category, stageMask, headerWords, aIsNode, structLen, structNodeMask, slotDesc };
}

/**
 * All node kinds (index 0..101 is kind 1..102). structLen and structNodeMask are given for every SH_STRUCT kind, so that forEachChild
 * and compaction know exactly which slots are nodes.
 */
export const SCHEMA_LIST: readonly NodeSchema[] = [
  // TIR-only (1..39)
  defSchema(TK_NO_SUB_TEMPLATE, "TK_NO_SUB_TEMPLATE", SH_SCALAR1, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=cookedStr,b=rawStr"),
  defSchema(TK_TEMPLATE, "TK_TEMPLATE", SH_SLICE, CAT_EXPR, ALLOW_TIR, false, 0, 0, "slice=[partNodes...]"),
  defSchema(TK_TAGGED_TEMPLATE, "TK_TAGGED_TEMPLATE", SH_CALL, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=tagNode,call=[args,targs]"),
  defSchema(TK_REGEX, "TK_REGEX", SH_SCALAR1, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=patternStr,b=flagsStr"),

  defSchema(TK_IDENT, "TK_IDENT", SH_SCALAR1, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=bindingId,b=nameStr"),
  defSchema(TK_PRIVATE_NAME, "TK_PRIVATE_NAME", SH_NODE_STR, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=recvOr0,b=privStr"),
  defSchema(TK_SUPER_PROP, "TK_SUPER_PROP", SH_NODE_STR, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=recvOr0,b=propStr"),

  defSchema(TK_DELETE, "TK_DELETE", SH_UNARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=target"),
  defSchema(TK_UPDATE, "TK_UPDATE", SH_UNARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=target,b=UpdateOp,flags=prefix"),
  defSchema(TK_ASSIGN, "TK_ASSIGN", SH_BINARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=lhs,b=rhs,flags=AssignOp"),
  defSchema(TK_ASSIGN_LOGICAL, "TK_ASSIGN_LOGICAL", SH_BINARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=lhs,b=rhs,flags=LOp"),
  defSchema(TK_TYPE_ASSERT, "TK_TYPE_ASSERT", SH_UNARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=expr,b=TypeAssertKind"),
  defSchema(TK_OPT_CHAIN, "TK_OPT_CHAIN", SH_UNARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=inner"),
  defSchema(TK_OPT_PROP, "TK_OPT_PROP", SH_NODE_STR, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=obj,b=propStr"),
  defSchema(TK_OPT_ELEM, "TK_OPT_ELEM", SH_BINARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=obj,b=index"),
  defSchema(TK_OPT_CALL, "TK_OPT_CALL", SH_CALL, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=callee,call=[args,targs]"),

  defSchema(TK_CALL, "TK_CALL", SH_CALL, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=callee,call=[args,targs]"),
  defSchema(TK_NEW, "TK_NEW", SH_CALL, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=callee,call=[args,targs]"),
  defSchema(TK_SPREAD, "TK_SPREAD", SH_UNARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=expr"),
  defSchema(TK_DYNAMIC_IMPORT, "TK_DYNAMIC_IMPORT", SH_UNARY, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=specExpr,b=targetDefOr0"),

  defSchema(TK_OBJ_SHORTHAND, "TK_OBJ_SHORTHAND", SH_NODE_STR, CAT_OBJ_ENTRY, ALLOW_TIR, true, 0, 0, "a=identNode,b=keyStr"),
  defSchema(TK_OBJ_SPREAD, "TK_OBJ_SPREAD", SH_UNARY, CAT_OBJ_ENTRY, ALLOW_TIR, true, 0, 0, "a=expr,b=preceding non-index static keys in literal class"),
  defSchema(TK_OBJ_METHOD, "TK_OBJ_METHOD", SH_NODE_STR, CAT_OBJ_ENTRY, ALLOW_TIR, true, 0, 0, "a=fnExpr,b=keyStr"),
  defSchema(TK_ARROW_FN, "TK_ARROW_FN", SH_HEAD_SLICE, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=funcDef,slice=[body,...params]"),
  defSchema(TK_FN_EXPR, "TK_FN_EXPR", SH_HEAD_SLICE, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=funcDef,slice=[body,...params]"),
  defSchema(TK_CLASS_EXPR, "TK_CLASS_EXPR", SH_HEAD_SLICE, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=classDef,slice=[superOr0,...members]"),

  defSchema(TK_PAT_OBJECT, "TK_PAT_OBJECT", SH_SLICE, CAT_PAT, ALLOW_TIR, false, 0, 0, "slice=[patProps...]"),
  defSchema(TK_PAT_ARRAY, "TK_PAT_ARRAY", SH_SLICE, CAT_PAT, ALLOW_TIR, false, 0, 0, "slice=[patElems...]"),
  defSchema(TK_PAT_PROP, "TK_PAT_PROP", SH_STRUCT, CAT_PAT, ALLOW_TIR, false, 3, 0b111, "a=keyStr,extra=[targetNode,defaultOr0,computedKeyOr0]"),
  defSchema(TK_PAT_ELEM, "TK_PAT_ELEM", SH_BINARY, CAT_PAT, ALLOW_TIR, true, 0, 0, "a=targetOr0,b=defaultOr0,flags=rest"),
  defSchema(TK_PAT_ASSIGN, "TK_PAT_ASSIGN", SH_BINARY, CAT_PAT, ALLOW_TIR, true, 0, 0, "a=targetNode,b=defaultExpr"),

  defSchema(TK_VAR_STMT, "TK_VAR_STMT", SH_BINARY, CAT_STMT, ALLOW_TIR, true, 0, 0, "a=targetNode,b=initOr0,flags=VarDeclKind"),
  defSchema(TK_WHILE, "TK_WHILE", SH_STRUCT, CAT_STMT, ALLOW_TIR, false, 2, 0b11, "a=labelStr,extra=[condNode,bodyNode]"),
  defSchema(TK_DO_WHILE, "TK_DO_WHILE", SH_STRUCT, CAT_STMT, ALLOW_TIR, false, 2, 0b11, "a=labelStr,extra=[bodyNode,condNode]"),
  defSchema(TK_FOR, "TK_FOR", SH_STRUCT, CAT_STMT, ALLOW_TIR, false, 4, 0b1111, "a=labelStr,extra=[initOr0,condOr0,updateOr0,bodyNode]"),
  defSchema(TK_FOR_OF, "TK_FOR_OF", SH_STRUCT, CAT_STMT, ALLOW_TIR, false, 3, 0b111, "a=labelStr,extra=[leftNode,iterNode,bodyNode]"),
  defSchema(TK_LABELED, "TK_LABELED", SH_NODE_STR, CAT_STMT, ALLOW_TIR, true, 0, 0, "a=stmtNode,b=labelStr"),
  defSchema(TK_FUNC_DECL, "TK_FUNC_DECL", SH_HEAD_SLICE, CAT_STMT, ALLOW_TIR, false, 0, 0, "a=funcDef,slice=[body,...params]"),
  defSchema(TK_CLASS_DECL, "TK_CLASS_DECL", SH_HEAD_SLICE, CAT_STMT, ALLOW_TIR, false, 0, 0, "a=classDef,slice=[superOr0,...members]"),

  // Shared (40..71)
  defSchema(HK_LIT_NUM, "HK_LIT_NUM", SH_BITS64, CAT_EXPR, ALLOW_BOTH, false, 0, 0, "a=f64Lo,b=f64Hi"),
  defSchema(HK_LIT_BIGINT, "HK_LIT_BIGINT", SH_BITS64, CAT_EXPR, ALLOW_BOTH, false, 0, 0, "a=i64LoOrStr,b=i64Hi"),
  defSchema(HK_LIT_STR, "HK_LIT_STR", SH_SCALAR1, CAT_EXPR, ALLOW_BOTH, false, 0, 0, "a=strId"),
  defSchema(HK_LIT_BOOL, "HK_LIT_BOOL", SH_SCALAR1, CAT_EXPR, ALLOW_BOTH, false, 0, 0, "a=0|1"),
  defSchema(HK_LIT_NULL, "HK_LIT_NULL", SH_NONE, CAT_EXPR, ALLOW_BOTH),
  defSchema(HK_LIT_UNDEF, "HK_LIT_UNDEF", SH_NONE, CAT_EXPR, ALLOW_BOTH),

  defSchema(HK_THIS, "HK_THIS", SH_NONE, CAT_EXPR, ALLOW_BOTH),
  defSchema(HK_UNARY, "HK_UNARY", SH_UNARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=operand,b=UOp"),
  defSchema(HK_BINARY, "HK_BINARY", SH_BINARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=left,b=right,flags=BOp"),
  defSchema(HK_LOGICAL, "HK_LOGICAL", SH_BINARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=left,b=right,flags=LOp"),
  defSchema(HK_COND, "HK_COND", SH_STRUCT, CAT_EXPR, ALLOW_BOTH, true, 2, 0b11, "a=condNode,extra=[thenNode,elseNode]"),
  defSchema(HK_SEQ, "HK_SEQ", SH_BINARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=first,b=second"),

  defSchema(HK_PROP, "HK_PROP", SH_NODE_STR, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=obj,b=propStr"),
  defSchema(HK_ELEM, "HK_ELEM", SH_BINARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=obj,b=index"),
  defSchema(HK_ARRAY_LIT, "HK_ARRAY_LIT", SH_SLICE, CAT_EXPR, ALLOW_BOTH, false, 0, 0, "slice=[elems...]"),
  defSchema(HK_OBJECT_LIT, "HK_OBJECT_LIT", SH_SLICE, CAT_EXPR, ALLOW_BOTH, false, 0, 0, "slice=[entries...]"),
  defSchema(HK_OBJ_PROP, "HK_OBJ_PROP", SH_NODE_STR, CAT_OBJ_ENTRY, ALLOW_BOTH, true, 0, 0, "a=valExpr,b=keyStr"),
  defSchema(HK_OBJ_ACCESSOR, "HK_OBJ_ACCESSOR", SH_STRUCT, CAT_OBJ_ENTRY, ALLOW_TIR, false, 2, 0b11, "a=keyStr,extra=[getterOr0,setterOr0]"),
  defSchema(HK_SUPER_CTOR, "HK_SUPER_CTOR", SH_CALL_RECV, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=recvExpr,call=[parentClassDef,args,targs]"),

  defSchema(HK_AWAIT, "HK_AWAIT", SH_UNARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=expr"),
  defSchema(HK_YIELD, "HK_YIELD", SH_UNARY, CAT_EXPR, ALLOW_BOTH, true, 0, 0, "a=exprOr0,flags=delegate"),

  defSchema(HK_BLOCK, "HK_BLOCK", SH_SLICE, CAT_STMT, ALLOW_BOTH, false, 0, 0, "slice=[stmts...],flags=labelStr16"),
  defSchema(HK_EXPR_STMT, "HK_EXPR_STMT", SH_UNARY, CAT_STMT, ALLOW_BOTH, true, 0, 0, "a=expr"),
  defSchema(HK_IF, "HK_IF", SH_STRUCT, CAT_STMT, ALLOW_BOTH, true, 2, 0b11, "a=condNode,extra=[thenStmt,elseStmtOr0]"),
  defSchema(HK_SWITCH, "HK_SWITCH", SH_HEAD_SLICE, CAT_STMT, ALLOW_BOTH, true, 0, 0, "a=discExpr,slice=[cases...],flags=labelStr16"),
  defSchema(HK_CASE, "HK_CASE", SH_HEAD_SLICE, CAT_CLAUSE, ALLOW_BOTH, true, 0, 0, "a=testExprOr0,slice=[stmts...]"),
  defSchema(HK_TRY, "HK_TRY", SH_STRUCT, CAT_STMT, ALLOW_BOTH, true, 2, 0b11, "a=tryBlock,extra=[catchOr0,finallyOr0]"),
  defSchema(HK_CATCH, "HK_CATCH", SH_STRUCT, CAT_CLAUSE, ALLOW_BOTH, false, 2, 0b11, "a=paramBindOr0,extra=[paramPatOr0,bodyBlock]"),
  defSchema(HK_BREAK, "HK_BREAK", SH_SCALAR1, CAT_STMT, ALLOW_BOTH, false, 0, 0, "a=labelStrOr0"),
  defSchema(HK_CONTINUE, "HK_CONTINUE", SH_SCALAR1, CAT_STMT, ALLOW_BOTH, false, 0, 0, "a=labelStrOr0"),
  defSchema(HK_RETURN, "HK_RETURN", SH_UNARY, CAT_STMT, ALLOW_BOTH, true, 0, 0, "a=exprOr0"),
  defSchema(HK_THROW, "HK_THROW", SH_UNARY, CAT_STMT, ALLOW_BOTH, true, 0, 0, "a=expr"),

  // HIR-only (72..95)
  defSchema(HK_LET, "HK_LET", SH_UNARY, CAT_STMT, ALLOW_HIR, true, 0, 0, "a=initOr0,b=bindingId,flags=VarDeclKind"),
  defSchema(HK_BLOCK_EXPR, "HK_BLOCK_EXPR", SH_HEAD_SLICE, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=resultExpr,slice=[stmts...]"),
  defSchema(HK_LOOP, "HK_LOOP", SH_STRUCT, CAT_STMT, ALLOW_HIR, false, 3, 0b111, "a=labelStrOr0,extra=[condOr0,updateOr0,bodyStmt]"),

  defSchema(HK_LOCAL_GET, "HK_LOCAL_GET", SH_SCALAR1, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=bindingId"),
  defSchema(HK_LOCAL_SET, "HK_LOCAL_SET", SH_UNARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=valExpr,b=bindingId"),
  defSchema(HK_GLOBAL_GET, "HK_GLOBAL_GET", SH_SCALAR1, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=defRef,flags=tdz"),
  defSchema(HK_GLOBAL_SET, "HK_GLOBAL_SET", SH_UNARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=valExpr,b=defRef,flags=tdz"),
  defSchema(HK_CAPTURE_GET, "HK_CAPTURE_GET", SH_SCALAR1, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=captureSlot,b=bindingId"),
  defSchema(HK_PROP_SET, "HK_PROP_SET", SH_STRUCT, CAT_EXPR, ALLOW_HIR, false, 3, 0b011, "a=propStr,extra=[objExpr,valExpr,targetType]"),
  defSchema(HK_ELEM_SET, "HK_ELEM_SET", SH_STRUCT, CAT_EXPR, ALLOW_HIR, true, 3, 0b011, "a=objExpr,extra=[idxExpr,valExpr,targetType]"),

  defSchema(HK_TUPLE_LIT, "HK_TUPLE_LIT", SH_SLICE, CAT_EXPR, ALLOW_HIR, false, 0, 0, "slice=[elems...]"),
  defSchema(HK_STR_JOIN, "HK_STR_JOIN", SH_SLICE, CAT_EXPR, ALLOW_HIR, false, 0, 0, "slice=[parts...],flags=evalPair"),
  defSchema(HK_CONVERT, "HK_CONVERT", SH_UNARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=expr,b=ConvKind"),

  defSchema(HK_CALL_DIRECT, "HK_CALL_DIRECT", SH_CALL, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=targetDef,call=[args,targs]"),
  defSchema(HK_CALL_METHOD, "HK_CALL_METHOD", SH_CALL_RECV, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=recvExpr,call=[memberOrDef,args,targs]"),
  defSchema(HK_CALL_CLOSURE, "HK_CALL_CLOSURE", SH_CALL, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=calleeExpr,call=[args,targs]"),
  defSchema(HK_CALL_SUPER, "HK_CALL_SUPER", SH_CALL_RECV, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=recvExpr,call=[superDef,args,targs]"),
  defSchema(HK_NEW_DIRECT, "HK_NEW_DIRECT", SH_CALL, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=classDef,call=[args,targs]"),
  defSchema(HK_INTRINSIC, "HK_INTRINSIC", SH_CALL, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=intrinsicId,call=[args,targs]"),

  // flags = 0, or k + 1: capture k is the closure itself (a recursive local function; the item is an HK_LIT_UNDEF placeholder, which the back end fills in once the closure exists)
  defSchema(HK_CLOSURE, "HK_CLOSURE", SH_HEAD_SLICE, CAT_EXPR, ALLOW_HIR, false, 0, 0, "a=funcDef,slice=[captures...],flags=selfCapture+1"),
  defSchema(HK_BOX_NEW, "HK_BOX_NEW", SH_UNARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=initExpr"),
  defSchema(HK_BOX_GET, "HK_BOX_GET", SH_UNARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=boxExpr"),
  defSchema(HK_BOX_SET, "HK_BOX_SET", SH_BINARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=boxExpr,b=valExpr"),

  defSchema(HK_INSTANCEOF, "HK_INSTANCEOF", SH_UNARY, CAT_EXPR, ALLOW_HIR, true, 0, 0, "a=expr,b=classDef"),

  defSchema(TK_FOR_IN, "TK_FOR_IN", SH_STRUCT, CAT_STMT, ALLOW_TIR, false, 3, 0b111, "a=labelStr,extra=[leftNode,objNode,bodyNode],flags=dict"),
  defSchema(TK_OBJ_COMPUTED, "TK_OBJ_COMPUTED", SH_BINARY, CAT_OBJ_ENTRY, ALLOW_TIR, true, 0, 0, "a=keyExpr,b=value,flags=preceding non-index static keys in literal class"),
  defSchema(TK_JSX_ELEM, "TK_JSX_ELEM", SH_CALL_RECV, CAT_EXPR, ALLOW_TIR, true, 0, 0, "a=tagExpr,call=[jsxFactoryDef,attrs...children,targs]"),
  defSchema(TK_JSX_FRAG, "TK_JSX_FRAG", SH_HEAD_SLICE, CAT_EXPR, ALLOW_TIR, false, 0, 0, "a=jsxFactoryDef,slice=[children...]"),
  defSchema(TK_JSX_ATTR, "TK_JSX_ATTR", SH_NODE_STR, CAT_OBJ_ENTRY, ALLOW_TIR, true, 0, 0, "a=valueOr0,b=nameStr"),
  defSchema(TK_JSX_SPREAD, "TK_JSX_SPREAD", SH_UNARY, CAT_OBJ_ENTRY, ALLOW_TIR, true, 0, 0, "a=expr"),
  defSchema(TK_DECORATOR, "TK_DECORATOR", SH_UNARY, CAT_STMT, ALLOW_TIR, true, 0, 0, "a=decoratorExpr,b=memberDef"),
];

/** The table by NodeKind (1..102); index 0 is undefined */
export const SCHEMA: readonly (NodeSchema | undefined)[] = [undefined, ...SCHEMA_LIST];

export function isValidNodeKind(kind: number): kind is NodeKind {
  return Number.isInteger(kind) && kind >= MIN_NODE_KIND && kind <= MAX_NODE_KIND;
}

export function schemaOf(kind: NodeKind): NodeSchema {
  const entry = SCHEMA[kind];
  if (entry === undefined) throw new RangeError(`Invalid NodeKind: ${kind}`);
  return entry;
}

export function isAllowedInTir(kind: NodeKind): boolean {
  return (schemaOf(kind).stageMask & ALLOW_TIR) !== 0;
}

export function isAllowedInHir(kind: NodeKind): boolean {
  return (schemaOf(kind).stageMask & ALLOW_HIR) !== 0;
}

export function isTirOnlyKind(kind: NodeKind): kind is TirOnlyKind {
  return schemaOf(kind).stageMask === ALLOW_TIR;
}

export function isHirOnlyKind(kind: NodeKind): kind is HirOnlyKind {
  return schemaOf(kind).stageMask === ALLOW_HIR;
}

export function isSharedKind(kind: NodeKind): kind is SharedNodeKind {
  return schemaOf(kind).stageMask === ALLOW_BOTH;
}

export function packKindFlags(kind: NodeKind, flags = 0): number {
  // A labelled block or switch keeps its label's string id here; cutting it would jump to another label.
  if (flags !== (flags & 0xffff)) throw new Error(`node flags ${flags} do not fit 16 bits (a label beyond string 65535 of its module?)`);
  return (kind & 0xffff) | (flags << 16);
}

/** The raw kind field of a node word: freed or corrupt nodes hold values outside NodeKind, so callers narrow with isValidNodeKind. */
export function unpackKind(w0: number): number {
  return w0 & 0xffff;
}

export function unpackFlags(w0: number): number {
  return w0 >>> 16;
}
