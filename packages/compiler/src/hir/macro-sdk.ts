// Public runtime closure: only IDs, node schema and type tags. Macro sessions are
// supplied by the host. Keep the editor, type table, wire format and verifier out.
import type { DECL_FLAGS } from "./tree/segment.ts";
export type { BindingId, DefKey, ExprId, LocalTypeId, ModuleKey, NodeId, StmtId, StrId } from "./ids.ts";
export type { ObjectMember, ObjectMemberInput, TypeEntry } from "./types/types.ts";
export { defineFinalize, defineMacro } from "./macro/define.ts";
export type { MacroWarningCode } from "./verify/verify-common.ts";
export type {
  DeclarationIdentity, DecoratorView, MacroObjectMember, MacroProject, TirEditor,
  GeneratedFunction, TirFinalizeContext, TirMacroContext, TirReader, TypeQueries,
} from "./macro/macro-api.ts";
export {
  NO_BIND, NO_DEF, NO_NODE, NO_TYPE, asBindingId, makeDefKey, makeModuleKey,
} from "./ids.ts";
export {
  isPathUnderDir, isPosixAbsolute, posixBasename, posixDirname, posixExtname, posixJoin, posixNormalize,
  posixRelative, posixResolve,
} from "./tree/logical-path.ts";
export {
  AOP_ASSIGN, ASSERT_AS, BOP_ADD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_DIV, BOP_EQ, BOP_EXP, BOP_GE,
  BOP_GT, BOP_IN, BOP_INSTANCEOF, BOP_LE, BOP_LT, BOP_MOD, BOP_MUL, BOP_NE, BOP_SHL, BOP_SHR, BOP_SUB,
  BOP_USHR, FLAG_FN_ASYNC, HK_ARRAY_LIT, HK_AWAIT, HK_BINARY, HK_BLOCK, HK_COND, HK_ELEM, HK_EXPR_STMT, HK_IF,
  HK_LIT_BIGINT, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_LIT_UNDEF, HK_LOGICAL, HK_OBJECT_LIT,
  HK_OBJ_PROP, HK_PROP, HK_RETURN, HK_SEQ, HK_SWITCH, HK_THIS, HK_THROW, HK_TRY, HK_UNARY, HK_YIELD, LOP_AND,
  LOP_NULLISH, LOP_OR, TK_ARROW_FN, TK_ASSIGN, TK_ASSIGN_LOGICAL, TK_CALL, TK_CLASS_DECL, TK_CLASS_EXPR,
  TK_DECORATOR, TK_DELETE, TK_DO_WHILE, TK_FN_EXPR, TK_FOR, TK_FOR_IN, TK_FOR_OF, TK_FUNC_DECL, TK_IDENT,
  TK_JSX_ATTR, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_SPREAD, TK_NEW, TK_NO_SUB_TEMPLATE, TK_OBJ_SHORTHAND,
  TK_OBJ_SPREAD, TK_OPT_CALL, TK_OPT_CHAIN, TK_OPT_ELEM, TK_OPT_PROP, TK_REGEX, TK_SPREAD, TK_TAGGED_TEMPLATE,
  TK_TEMPLATE, TK_TYPE_ASSERT, TK_UPDATE, TK_VAR_STMT, TK_WHILE, TK_OBJ_METHOD, HK_OBJ_ACCESSOR, UOP_BIT_NOT, UOP_NEG, UOP_NOT, UOP_POS,
  UOP_TYPEOF, UOP_VOID, VAR_CONST, VAR_LET, ASSERT_NON_NULL, TK_PAT_OBJECT, TK_PAT_ARRAY, TK_PAT_PROP, TK_PAT_ELEM, TK_PAT_ASSIGN,
} from "./schema.ts";
// The value, checked by its type: segment.ts would bring the compiler with it.
export const DECL_FLAG_STATIC: (typeof DECL_FLAGS)["STATIC"] = 4;
export { BIND_CLASS, BIND_CONST, BIND_FUNC, BIND_IMPORT, BIND_LET, BIND_PARAM, BIND_FLAG_PARAM_PATTERN } from "./shared/bind-kinds.ts";
export {
  LIT_NUMBER, LIT_STRING, MEM_METHOD, MEM_NONE, MEM_READONLY, TUP_REQ, TUP_REST, TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_CLASS, TY_FUNC, TY_IFACE, TY_LIT, TY_NEVER, TY_NUMBER,
  TY_POLY_THIS, TY_STRING, TY_TUPLE, TY_UNION, TY_UNKNOWN, TY_VOID, MEM_OPTIONAL, TY_UNDEFINED, TY_NULL, TY_OBJECT, TY_INTERSECTION, TY_TPARAM,
  TY_MACHINE, MACH_F32, MACH_I32, MACH_I64,
} from "./types/type-tags.ts";
