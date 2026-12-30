import LithFormal.EngineTypes.TypeEntry
import LithFormal.ValueSemantics

namespace LithFormal.EngineTypes
open LithFormal.EmitTs
set_option lith.tsFile "mir/analysis/type-guards.gen.ts"

-- MIR classes are observations, not nominal types. In particular object is
-- a coarse reference class; an intersection retains a precise primitive class.
abbrev TypeClass := Nat
ts_type TypeClass => "TypeClass" from "mir/ir/type-class.ts"
ts_const CLS_OTHER : Nat := 0 from "mir/ir/type-class.ts"
ts_const CLS_NUMBER : Nat := 1 from "mir/ir/type-class.ts"
ts_const CLS_BOOLEAN : Nat := 2 from "mir/ir/type-class.ts"
ts_const CLS_STRING : Nat := 3 from "mir/ir/type-class.ts"
ts_const CLS_BIGINT : Nat := 4 from "mir/ir/type-class.ts"
ts_const CLS_VOID : Nat := 5 from "mir/ir/type-class.ts"
ts_const CLS_NULLISH : Nat := 6 from "mir/ir/type-class.ts"
ts_const CLS_OBJECT : Nat := 7 from "mir/ir/type-class.ts"

/-- The class of a union: one class when both sides agree, otherwise CLS_OTHER. -/
private ts_def joinClass (a b : TypeClass) : TypeClass :=
  if a == b then a else CLS_OTHER

/-- The class of an intersection: the more precise side; object never hides a primitive class. -/
private ts_def meetClass (a b : TypeClass) : TypeClass :=
  if a == CLS_OTHER then b
  else if b == CLS_OTHER then a
  else if a == CLS_OBJECT then b
  else a

/-- The class of a literal type. -/
private ts_def litClass (lit : LitValue) : TypeClass :=
  match lit with
  | .boolean _ => CLS_BOOLEAN
  | .number _ => CLS_NUMBER
  | .string _ => CLS_STRING
  | .bigint _ => CLS_BIGINT

ts_const REP_VOID : Nat := 1 from "mir/ir/ops.ts"
ts_const REP_BOOL : Nat := 2 from "mir/ir/ops.ts"
ts_const REP_F64 : Nat := 4 from "mir/ir/ops.ts"
ts_const REP_REF : Nat := 8 from "mir/ir/ops.ts"
ts_const REP_VALUE : Nat := 9 from "mir/ir/ops.ts"

/-- The machine representation every value of a class shares. -/
private ts_def classRep (cls : TypeClass) : Nat :=
  if cls == CLS_NUMBER then REP_F64
  else if cls == CLS_BOOLEAN then REP_BOOL
  else if cls == CLS_STRING || cls == CLS_OBJECT then REP_REF
  else if cls == CLS_VOID then REP_VOID
  else REP_VALUE

/-- A row admitting a non-reference primitive needs the boxed value representation. -/
private ts_def rowNeedsValue (mask : Nat) : Bool :=
  (mask &&& ADMITS_NUMBER != 0 || mask &&& ADMITS_BOOLEAN != 0) || mask &&& ADMITS_BIGINT != 0

/-- The literal an enum member denotes. -/
private ts_def memberLiteral (m : EnumMemberValue) : LitValue :=
  match m with
  | .number _ numValue => LitValue.number numValue
  | .string _ strValue => LitValue.string strValue

/-- The literals an enum type admits: all members, or the one it names. -/
private ts_def enumLiterals (memberName : String) (members : List EnumMemberValue) : List LitValue :=
  (members.filter (fun m => memberName.isEmpty || m.name == memberName)).map memberLiteral

theorem enumLiterals_member {memberName members lit} :
    lit ∈ enumLiterals memberName members ↔
      ∃ m ∈ members, (memberName.isEmpty || m.name == memberName) = true ∧ memberLiteral m = lit := by
  simp only [enumLiterals, List.mem_map, List.mem_filter]
  constructor
  · rintro ⟨m, ⟨hm, hn⟩, hl⟩
    exact ⟨m, hm, hn, hl⟩
  · rintro ⟨m, hm, hn, hl⟩
    exact ⟨m, ⟨hm, hn⟩, hl⟩

/-- The class of an enum type: number or string when all its literals agree. -/
private ts_def enumClass (memberName : String) (members : List EnumMemberValue) : TypeClass :=
  let classes := (enumLiterals memberName members).map litClass
  if classes.isEmpty then CLS_OTHER
  else if classes.all (fun c => c == CLS_NUMBER) then CLS_NUMBER
  else if classes.all (fun c => c == CLS_STRING) then CLS_STRING
  else CLS_OTHER

structure TupleSlot where
  type : TypeId
  optional : Bool

structure TupleSlots where
  required : Nat
  fixed : List TupleSlot
  rest : List TypeId

ts_interface TupleSlot
ts_interface TupleSlots

/-- A tuple's guard shape: required length, fixed slots (optional ones also admit undefined), rest elements. -/
private ts_def tupleSlots (elements : List TupleElem) : TupleSlots :=
  TupleSlots.mk (elements.filter (fun el => el.kind == TUP_REQ)).length
    ((elements.filter (fun el => el.kind != TUP_REST)).map (fun el => TupleSlot.mk el.type (el.kind == TUP_OPT)))
    ((elements.filter (fun el => el.kind == TUP_REST)).map (fun el => el.type))

/-! ## Recursive guard and class cores

The recursive walks behind runtime type checks and representations, over the real `TypeEntry` table: the atom set a
check tests (`guardAtomsOf`, formerly `emit/functions/m5-type-check.ts` `atomsOf`), the class (`guardClassOf`), the representation
(`guardRepOf`), the reference-check kind (`guardRefKindOf`), nullability (`guardAdmitsNullish`) and array storage
(`guardIsArrayLike`). Type ids are `Int`: the MIR-internal types `MTY_*` are negative. The read-only table queries are
the `GuardCtx` callbacks. A construct with no runtime check is an error atom (`errors`), never a silent `any`; the
source-level proofs follow below. Physical admission and the final cell and unbox checks are in `GuardAdmission.lean`. -/

/-- How a `lith:bindings:rt` interface travels: a managed `Bytes` / `Table` object, an opaque token, or neither. -/
inductive RtBinding where
  | plain | bytes | table | token
  deriving DecidableEq

ts_strings RtBinding

/-- The read-only type queries of the guard and class walks. -/
structure GuardCtx where
  getType : Int → Option TypeEntry
  /-- The structural body of a declared interface (the DECL_IFACE of TIR), if it has one. -/
  ifaceBody : DefKey → Option TypeId
  /-- The interface is declared in a program source module (a missing body is then an upstream gap). -/
  ifaceInProgram : DefKey → Bool
  rtBinding : DefKey → RtBinding

ts_interface GuardCtx

ts_host closedIndexMembers (_ctx : GuardCtx) (_row _key : TypeId) : Option (List ObjectMember) from "hir/types/types.ts"
ts_host isIntrinsicClass (_d : DefKey) : Bool from "mir/ir/type-class.ts"

ts_const MTY_BOOLEAN : Int := -1 from "mir/ir/ops.ts"
ts_const MTY_NUMBER : Int := -2 from "mir/ir/ops.ts"
ts_const MTY_STRING : Int := -3 from "mir/ir/ops.ts"
ts_const MTY_UNKNOWN : Int := -4 from "mir/ir/ops.ts"
ts_const MTY_VOID : Int := -5 from "mir/ir/ops.ts"
ts_const MTY_UNDEFINED : Int := -6 from "mir/ir/ops.ts"
ts_const MTY_NULL : Int := -7 from "mir/ir/ops.ts"
ts_const MTY_I32 : Int := -8 from "mir/ir/ops.ts"
ts_const MTY_INT : Int := -9 from "mir/ir/ops.ts"
ts_const REP_I32 : Nat := 3 from "mir/ir/ops.ts"
ts_const REP_I64 : Nat := 5 from "mir/ir/ops.ts"
ts_const REP_F32 : Nat := 6 from "mir/ir/ops.ts"
ts_const REP_U32 : Nat := 11 from "mir/ir/ops.ts"
ts_const MACH_I32 : Nat := 1 from "hir/types/types.ts"
ts_const MACH_I64 : Nat := 2 from "hir/types/types.ts"
ts_const MACH_F32 : Nat := 3 from "hir/types/types.ts"
ts_const MACH_U32 : Nat := 5 from "hir/types/types.ts"
ts_const MEM_OPTIONAL : Nat := 1 from "hir/types/types.ts"
ts_const OBJ_FLAG_NONNULLISH_TOP : Nat := 1 from "hir/types/types.ts"
ts_const OBJ_ADMITS_SHIFT : Nat := 3 from "hir/types/types.ts"
ts_const TYPE_BOXED_I64 : Nat := 14 from "emit/ir/m5-abi.gen.ts"
ts_const TYPE_BYTES : Nat := 15 from "emit/ir/m5-abi.gen.ts"
ts_const TYPE_MAP : Nat := 17 from "emit/ir/m5-abi.gen.ts"
ts_const TYPE_SET : Nat := 18 from "emit/ir/m5-abi.gen.ts"
ts_const TYPE_RECORD : Nat := 19 from "emit/ir/m5-abi.gen.ts"
ts_const TYPE_BIGINT : Nat := 20 from "emit/ir/m5-abi.gen.ts"

/-- Recursion budget of every walk; a type nests far less deeply. -/
private ts_def GUARD_FUEL : Nat := 1048576

/-! ### Atom sets -/

/-- One atom a check accepts on its own (`any` checks nothing). -/
inductive GuardFlag where
  | any | nul | undef | num | bool | str | arr | fn | obj | nonPrimitive | heap
  deriving DecidableEq

ts_strings GuardFlag

/-- A fixed tuple slot: its element type and whether it may be absent (then it also admits undefined). -/
structure GuardSlot where
  type : Int
  optional : Bool

/-- A tuple check: at least `required` elements, the fixed slots, then rest elements (`rest`), the child types expanded
under `path`. -/
structure GuardTuple where
  required : Nat
  fixed : List GuardSlot
  rest : Option Int
  path : List Int

/-- A conjunction alternative: the value must pass every member's check, each expanded under `path`. -/
structure GuardInter where
  members : List Int
  path : List Int

/-- What a check of one type tests: the value passes when it matches one atom of any kind (and every member of one
intersection). `errors` is non-empty when the type has no runtime check (the caller reports an ICE). -/
structure GuardAtoms where
  flags : List GuardFlag
  literals : List LitValue
  classes : List DefKey
  typeIds : List Nat
  tuples : List GuardTuple
  intersections : List GuardInter
  errors : List String

ts_interface GuardSlot
ts_interface GuardTuple
ts_interface GuardInter
ts_interface GuardAtoms

private ts_def atomsWith (flags : List GuardFlag) : GuardAtoms := GuardAtoms.mk flags [] [] [] [] [] []

private ts_def atomsError (reason : String) : GuardAtoms := GuardAtoms.mk [] [] [] [] [] [] [reason]

private ts_def atomsTypeIds (ids : List Nat) : GuardAtoms := GuardAtoms.mk [] [] [] ids [] [] []

/-- Either side's atoms (classes and type ids kept duplicate-free). -/
private ts_def mergeAtoms (a b : GuardAtoms) : GuardAtoms :=
  GuardAtoms.mk (a.flags ++ b.flags) (a.literals ++ b.literals)
    (a.classes ++ b.classes.filter (fun c => !a.classes.contains c))
    (a.typeIds ++ b.typeIds.filter (fun i => !a.typeIds.contains i))
    (a.tuples ++ b.tuples) (a.intersections ++ b.intersections) (a.errors ++ b.errors)

private ts_def flagIf (cond : Bool) (flag : GuardFlag) : List GuardFlag := if cond then [flag] else []

/-- The primitives an admission mask lets through: bigint by its exact type id. -/
private ts_def admitAtoms (mask : Nat) : GuardAtoms :=
  GuardAtoms.mk
    (flagIf (mask &&& ADMITS_STRING != 0) GuardFlag.str ++ flagIf (mask &&& ADMITS_NUMBER != 0) GuardFlag.num ++
      flagIf (mask &&& ADMITS_BOOLEAN != 0) GuardFlag.bool)
    [] [] (if mask &&& ADMITS_BIGINT != 0 then [TYPE_BIGINT] else []) [] [] []

/-- The admission mask of an object row (`primitiveAdmits` of a TY_OBJECT). -/
private ts_def objectAdmits (flags : Nat) : Nat := (flags >>> OBJ_ADMITS_SHIFT) &&& 15

/-- `{}`: no signatures, and flagged as the non-nullish top or without members and index signatures. -/
private ts_def nonNullishTop (members : List ObjectMember) (calls ctors : List FuncSig) (si ni : Option IndexSig)
    (flags : Nat) : Bool :=
  calls.isEmpty && ctors.isEmpty &&
    (flags &&& OBJ_FLAG_NONNULLISH_TOP != 0 || (members.isEmpty && si.isNone && ni.isNone))

/-- A tuple check over its elements, children expanded under `path`. -/
private ts_def guardTuple (elements : List TupleElem) (path : List Int) : GuardTuple :=
  let s := tupleSlots elements
  let rest := s.rest.map (fun r => ((r : TypeId) : Int))
  GuardTuple.mk s.required (s.fixed.map (fun sl => GuardSlot.mk sl.type sl.optional)) rest.getLast? path

/-- The key of an indexed access: a type parameter stands for its constraint. -/
private ts_def indexKey (ctx : GuardCtx) (key : TypeId) : TypeId :=
  let entry := ctx.getType key
  match entry with
  | some k =>
    match k with
    | TypeEntry.tparam _ _ constraint _ => constraint
    | _ => key
  | none => key

/-- The MIR-internal types. -/
private ts_def mtyAtoms (t : Int) : GuardAtoms :=
  if t == MTY_NULL then atomsWith [GuardFlag.nul]
  else if t == MTY_UNDEFINED || t == MTY_VOID then atomsWith [GuardFlag.undef]
  else if t == MTY_NUMBER || t == MTY_I32 || t == MTY_INT then atomsWith [GuardFlag.num]
  else if t == MTY_BOOLEAN then atomsWith [GuardFlag.bool]
  else if t == MTY_STRING then atomsWith [GuardFlag.str]
  else if t == MTY_UNKNOWN then atomsWith [GuardFlag.any]
  else atomsError "unknown MIR type"

private ts_def atomsAt (fuel : Nat) (ctx : GuardCtx) (path : List Int) (t : Int) : GuardAtoms :=
  match fuel with
  | 0 => atomsError "type check recursion budget exhausted"
  | n + 1 =>
    if t == 0 || path.contains t then atomsWith [GuardFlag.any]
    else
      let entry := ctx.getType t
      match entry with
      | none => atomsError "type id without a table entry"
      | some e =>
        let inner := t :: path
        match e with
        | TypeEntry.never => atomsWith []
        | .unknown => atomsWith [GuardFlag.any]
        | .void | .undefined => atomsWith [GuardFlag.undef]
        | .null => atomsWith [GuardFlag.nul]
        | .number => atomsWith [GuardFlag.num]
        | .boolean => atomsWith [GuardFlag.bool]
        | .string | .template _ _ => atomsWith [GuardFlag.str]
        | .bigint => atomsTypeIds [TYPE_BIGINT]
        | .array _ _ => atomsWith [GuardFlag.arr]
        | .func _ => atomsWith [GuardFlag.fn]
        | .objectKw => atomsWith [GuardFlag.nonPrimitive]
        | .lit lit => GuardAtoms.mk [] [lit] [] [] [] [] []
        | .enum _ memberName members =>
          -- TypeScript gives `F.A | F.B` and any other arithmetic the type F of a numeric enum. A member type keeps its literal.
          if memberName.isEmpty && enumClass memberName members == CLS_NUMBER then atomsWith [GuardFlag.num]
          else GuardAtoms.mk [] (enumLiterals memberName members) [] [] [] [] []
        | .tparam _ _ constraint _ => atomsAt n ctx inner constraint
        | .delayed spec resolved =>
          if resolved != 0 then atomsAt n ctx inner resolved
          else
            match spec with
            | DelayedSpec.indexAccess objectType indexType =>
              let fields := closedIndexMembers ctx objectType (indexKey ctx indexType)
              match fields with
              | some ms =>
                ms.foldl (fun acc m => mergeAtoms (mergeAtoms acc (atomsAt n ctx inner m.type))
                  (atomsWith (flagIf (m.flags &&& MEM_OPTIONAL != 0) GuardFlag.undef))) (atomsWith [])
              | none => atomsError "indexed access into an open row"
            | DelayedSpec.awaited _ => atomsWith [GuardFlag.any]
        | .union members => members.foldl (fun acc m => mergeAtoms acc (atomsAt n ctx inner (m : TypeId))) (atomsWith [])
        | .intersection members =>
          GuardAtoms.mk [] [] [] [] [] [GuardInter.mk (members.map (fun m => ((m : TypeId) : Int))) inner] []
        | .tuple elements _ => GuardAtoms.mk [] [] [] [] [guardTuple elements inner] [] []
        | .object members calls ctors si ni flags =>
          mergeAtoms
            (if !calls.isEmpty || !ctors.isEmpty then atomsWith [GuardFlag.fn]
              else if nonNullishTop members calls ctors si ni flags then
                atomsWith [GuardFlag.num, GuardFlag.bool, GuardFlag.heap]
              else atomsWith [GuardFlag.obj])
            (admitAtoms (objectAdmits flags))
        | .«class» d _ => if isIntrinsicClass d then atomsWith [GuardFlag.heap] else GuardAtoms.mk [] [] [d] [] [] [] []
        | .iface d _ admits =>
          let binding := ctx.rtBinding d
          if binding == RtBinding.bytes then atomsTypeIds [TYPE_BYTES]
          else if binding == RtBinding.table then atomsTypeIds [TYPE_MAP, TYPE_SET, TYPE_RECORD]
          else if binding == RtBinding.token then atomsWith [GuardFlag.any]
          else
            let body := ctx.ifaceBody d
            match body with
            | some b => mergeAtoms (admitAtoms admits) (atomsAt n ctx inner b)
            | none =>
              if ctx.ifaceInProgram d then atomsError "interface declared in the program has no structural body"
              else mergeAtoms (admitAtoms admits) (atomsWith [GuardFlag.nonPrimitive])
        | .box _ => atomsWith [GuardFlag.heap]
        | .machine k =>
          if k == MACH_I32 || k == MACH_U32 || k == MACH_F32 then atomsWith [GuardFlag.num]
          else if k == MACH_I64 then atomsTypeIds [TYPE_BOXED_I64]
          else atomsError "machine type without a runtime check"
        | .wellknownSym _ => atomsError "well-known symbol type without a runtime check"
        | .polyThis _ => atomsError "polymorphic this type without a runtime check"

/-- The atoms a runtime check of `t` tests. `path` holds the ids being expanded: `[]` at the top, a tuple slot or an
intersection member is expanded under the `path` stored with it. -/
ts_def guardAtomsOf (ctx : GuardCtx) (path : List Int) (t : Int) : GuardAtoms :=
  if t < 0 then mtyAtoms t else atomsAt GUARD_FUEL ctx path t

/-! ### Classes and representations -/

private ts_def mtyClass (t : Int) : TypeClass :=
  if t == MTY_BOOLEAN then CLS_BOOLEAN
  else if t == MTY_NUMBER || t == MTY_INT then CLS_NUMBER
  else if t == MTY_STRING then CLS_STRING
  else if t == MTY_VOID then CLS_VOID
  else if t == MTY_UNDEFINED || t == MTY_NULL then CLS_NULLISH
  else CLS_OTHER

/-- An interface whose body is the non-nullish top `{}` (it also holds primitives). -/
private ts_def bodyIsTop (ctx : GuardCtx) (body : Option TypeId) : Bool :=
  match body with
  | none => false
  | some b =>
    let entry := ctx.getType b
    match entry with
    | none => false
    | some e =>
      match e with
      | TypeEntry.object members calls ctors si ni flags => nonNullishTop members calls ctors si ni flags
      | _ => false

private ts_def classAt (fuel : Nat) (ctx : GuardCtx) (path : List Int) (t : Int) : TypeClass :=
  match fuel with
  | 0 => CLS_OTHER
  | n + 1 =>
    if t == 0 || path.contains t then CLS_OTHER
    else
      let entry := ctx.getType t
      match entry with
      | none => CLS_OTHER
      | some e =>
        let inner := t :: path
        match e with
        | TypeEntry.never | .unknown => CLS_OTHER
        | .void => CLS_VOID
        | .undefined | .null => CLS_NULLISH
        | .number => CLS_NUMBER
        | .boolean => CLS_BOOLEAN
        | .string | .template _ _ => CLS_STRING
        | .bigint => CLS_BIGINT
        | .array _ _ | .func _ | .objectKw | .«class» _ _ | .tuple _ _ => CLS_OBJECT
        | .lit lit => litClass lit
        | .tparam _ _ constraint _ => classAt n ctx inner constraint
        | .delayed _ resolved => if resolved != 0 then classAt n ctx inner resolved else CLS_OTHER
        | .enum _ memberName members => enumClass memberName members
        | .object members calls ctors si ni flags =>
          if nonNullishTop members calls ctors si ni flags || rowNeedsValue (objectAdmits flags) then CLS_OTHER
          else CLS_OBJECT
        | .iface d _ admits =>
          if ctx.rtBinding d == RtBinding.token || rowNeedsValue admits || bodyIsTop ctx (ctx.ifaceBody d) then CLS_OTHER
          else CLS_OBJECT
        | .union members =>
          match members with
          | [] => CLS_OTHER
          | m :: rest => rest.foldl (fun acc x => joinClass acc (classAt n ctx inner (x : TypeId))) (classAt n ctx inner m)
        | .intersection members =>
          match members with
          | [] => CLS_OTHER
          | m :: rest => rest.foldl (fun acc x => meetClass acc (classAt n ctx inner (x : TypeId))) (classAt n ctx inner m)
        | .machine k => if k == MACH_I32 || k == MACH_U32 || k == MACH_F32 then CLS_NUMBER else CLS_OTHER
        | .wellknownSym _ | .polyThis _ | .box _ => CLS_OTHER

/-- The class every value of `t` belongs to (CLS_OTHER: no single class; a cycle is cut there). -/
ts_def guardClassOf (ctx : GuardCtx) (t : Int) : TypeClass :=
  if t < 0 then mtyClass t else classAt GUARD_FUEL ctx [] t

/-- Representations fixed by the entry itself (machine types, never, capture boxes). -/
private ts_def entryRep (entry : Option TypeEntry) : Option Nat :=
  match entry with
  | none => none
  | some e =>
    match e with
    | TypeEntry.machine k =>
      some (if k == MACH_I32 then REP_I32 else if k == MACH_U32 then REP_U32 else if k == MACH_I64 then REP_I64
        else if k == MACH_F32 then REP_F32 else REP_VALUE)
    | .never => some REP_VALUE
    | .box _ => some REP_REF
    | _ => none

/-- The physical representation of `t` (mir.md §4.4). -/
ts_def guardRepOf (ctx : GuardCtx) (t : Int) : Nat :=
  let fixed := if t > 0 then entryRep (ctx.getType t) else none
  match fixed with
  | some rep => rep
  | none => if t == MTY_I32 then REP_I32 else if t == MTY_INT then REP_I64 else classRep (guardClassOf ctx t)

/-! ### Reference kinds, nullability, array storage (depth budget 16, as before) -/

abbrev RefKind := Nat
ts_type RefKind => "RefKind" from "mir/ir/type-class.ts"
ts_const REFK_HEAP : Nat := 0 from "mir/ir/type-class.ts"
ts_const REFK_STRING : Nat := 1 from "mir/ir/type-class.ts"
ts_const REFK_ARRAY : Nat := 2 from "mir/ir/type-class.ts"
ts_const REFK_FUNCTION : Nat := 3 from "mir/ir/type-class.ts"

private ts_def DEPTH_FUEL : Nat := 17

private ts_def refKindAt (fuel : Nat) (ctx : GuardCtx) (t : Int) : RefKind :=
  match fuel with
  | 0 => REFK_HEAP
  | n + 1 =>
    if t < 0 then (if t == MTY_STRING then REFK_STRING else REFK_HEAP)
    else if t == 0 then REFK_HEAP
    else
      let entry := ctx.getType t
      match entry with
      | none => REFK_HEAP
      | some e =>
        match e with
        | TypeEntry.string | .template _ _ => REFK_STRING
        | .lit lit =>
          match lit with
          | LitValue.string _ => REFK_STRING
          | _ => REFK_HEAP
        | .enum _ _ members =>
          if !members.isEmpty && members.all (fun m => m matches EnumMemberValue.string _ _) then REFK_STRING
          else REFK_HEAP
        | .array _ _ | .tuple _ _ => REFK_ARRAY
        | .func _ => REFK_FUNCTION
        | .object _ calls ctors _ _ _ => if !calls.isEmpty || !ctors.isEmpty then REFK_FUNCTION else REFK_HEAP
        | .delayed _ resolved => if resolved != 0 then refKindAt n ctx resolved else REFK_HEAP
        | .union members =>
          match members with
          | [] => REFK_HEAP
          | m :: rest =>
            let k := refKindAt n ctx m
            if rest.all (fun x => refKindAt n ctx (x : TypeId) == k) then k else REFK_HEAP
        | .intersection members =>
          let ks := members.map (fun m => refKindAt n ctx (m : TypeId))
          if ks.contains REFK_FUNCTION then REFK_FUNCTION
          else if ks.contains REFK_ARRAY then REFK_ARRAY
          else if ks.contains REFK_STRING then REFK_STRING
          else REFK_HEAP
        | _ => REFK_HEAP

/-- The tag check a REP_REF unbox of `t` needs: string, array storage, function, or only a heap pointer. -/
ts_def guardRefKindOf (ctx : GuardCtx) (t : Int) : RefKind := refKindAt DEPTH_FUEL ctx t

private ts_def nullishAt (fuel : Nat) (ctx : GuardCtx) (t : Int) : Bool :=
  match fuel with
  | 0 => true
  | n + 1 =>
    if t == MTY_NULL || t == MTY_UNDEFINED || t == MTY_VOID then true
    else if t < 0 then !(t == MTY_BOOLEAN || t == MTY_NUMBER || t == MTY_STRING || t == MTY_I32 || t == MTY_INT)
    else if t == 0 then true
    else
      let entry := ctx.getType t
      match entry with
      | none => true
      | some e =>
        match e with
        | TypeEntry.null | .undefined | .void => true
        | .number | .boolean | .string | .bigint | .lit _ | .template _ _ | .enum _ _ _ | .«class» _ _ | .tuple _ _
        | .object _ _ _ _ _ _ | .objectKw | .iface _ _ _ | .box _ | .machine _ => false
        | .union members => members.any (fun m => nullishAt n ctx (m : TypeId))
        | .delayed _ resolved => if resolved != 0 then nullishAt n ctx resolved else true
        | .never | .unknown | .wellknownSym _ | .polyThis _ | .array _ _ | .func _ | .tparam _ _ _ _
        | .intersection _ => true

/-- Whether null or undefined may be a value of `t` (true when unsure: the caller then keeps the nullish case). -/
ts_def guardAdmitsNullish (ctx : GuardCtx) (t : Int) : Bool := nullishAt DEPTH_FUEL ctx t

private ts_def isFuncType (ctx : GuardCtx) (t : Int) : Bool :=
  let entry := ctx.getType t
  match entry with
  | some e => (e matches TypeEntry.func _)
  | none => false

private ts_def arrayLikeAt (fuel : Nat) (ctx : GuardCtx) (t : Int) : Bool :=
  match fuel with
  | 0 => false
  | n + 1 =>
    if t <= 0 then false
    else
      let entry := ctx.getType t
      match entry with
      | none => false
      | some e =>
        match e with
        | TypeEntry.array _ _ | .tuple _ _ => true
        | .delayed _ resolved => resolved != 0 && arrayLikeAt n ctx resolved
        | .union members => !members.isEmpty && members.all (fun m => arrayLikeAt n ctx (m : TypeId))
        | .intersection members =>
          members.any (fun m => arrayLikeAt n ctx (m : TypeId)) && !members.any (fun m => isFuncType ctx (m : TypeId))
        | _ => false

/-- Values of `t` are array objects (arrays, tuples, unions of them, intersections with one and no function). -/
ts_def guardIsArrayLike (ctx : GuardCtx) (t : Int) : Bool := arrayLikeAt DEPTH_FUEL ctx t

end LithFormal.EngineTypes

/-! ### Safety of the recursive cores against `Spec.Denotes` (ValueSemantics.lean)

`Agrees ctx c` ties the checker's table queries to the specification's world: the same table, interface bodies the
expansion's values also inhabit (a library interface without a body holds non-primitive heap objects), declared bodies
that are object or function rows, admission masks that only let their primitives through, and the runtime type ids the checks
compare. Capture cells carry heap references even when their fields hold primitives. -/

namespace LithFormal.EngineTypes
open LithFormal.Spec (Denotes DenotesK StepEntry Step Slots decode denotes_step1 denotes_unfold_entry)

/-- The heap object behind a non-primitive (`object` / interface) check: neither a string nor a bigint. -/
def NonPrimitiveObj (c : Spec.Ctx) (w : Spec.Word) : Prop :=
  ∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)

/-- The shallow erased runtime skeleton of an interface's declared body (independent of generic type arguments and
    contravariant/invariant member types): either a function row holding a closure, or an object row whose
    head flags/callability/primitive admission hold at `w`. -/
def BodyShapeHolds (c : Spec.Ctx) (body : TypeId) (w : Spec.Word) : Prop :=
  ∃ e, c.types body = some e ∧
    match e with
    | .func _ => ∃ props, c.obj w = some (.closure props)
    | .object _ cs ks _ _ fl =>
      (cs = [] ∧ ks = [] ∧ fl &&& 1 ≠ 0 ∧ (decode w matches .null | .undefined) = false) ∨
      (cs = [] ∧ ks = [] ∧ c.admits ((fl >>> 3) &&& 15) w) ∨
      (NonPrimitiveObj c w ∧
        (cs = [] ∨ ∃ props, c.obj w = some (.closure props)) ∧
        (ks = [] ∨ ∃ props, c.obj w = some (.closure props)))
    | _ => False

structure Agrees (ctx : GuardCtx) (c : Spec.Ctx) (tid : Spec.Word → Nat → Prop) : Prop where
  types : ∀ n : Nat, ctx.getType n = c.types n
  /-- NO_TYPE has no entry. -/
  noType : c.types 0 = none
  iface : ∀ d args b w, c.expandIface d args = some b → Denotes c b w →
    match ctx.ifaceBody d with
    | some body => BodyShapeHolds c body w
    | none => NonPrimitiveObj c w
  /-- An interface's declared body does not admit primitives that the interface's own admission mask excludes. -/
  bodyAdmits : ∀ t d args mask b body ms cs ks si ni fl,
    c.types t = some (.iface d args mask) →
    c.expandIface d args = some b → ctx.ifaceBody d = some body →
    c.types body = some (.object ms cs ks si ni fl) →
    rowNeedsValue mask = false → rowNeedsValue (objectAdmits fl) = false
  admits : ∀ mask w, c.admits mask w →
    (mask &&& ADMITS_STRING ≠ 0 ∧ ∃ s, c.text w s) ∨ (mask &&& ADMITS_NUMBER ≠ 0 ∧ (decode w matches .number _)) ∨
    (mask &&& ADMITS_BOOLEAN ≠ 0 ∧ (decode w matches .bool _)) ∨ (mask &&& ADMITS_BIGINT ≠ 0 ∧ ∃ n, c.obj w = some (.big n))
  bigint : ∀ w n, c.obj w = some (.big n) → tid w TYPE_BIGINT
  boxedI64 : ∀ w bits, c.obj w = some (.i64Box bits) → tid w TYPE_BOXED_I64
  /-- A managed `lith:bindings:rt` interface holds only its runtime objects. -/
  managed : ∀ d args mask w, ctx.rtBinding d ≠ .plain → ctx.rtBinding d ≠ .token →
    (c.admits mask w ∨ ∃ b, c.expandIface d args = some b ∧ Denotes c b w) →
    (ctx.rtBinding d = .bytes ∧ tid w TYPE_BYTES) ∨
    (ctx.rtBinding d = .table ∧ (tid w TYPE_MAP ∨ tid w TYPE_SET ∨ tid w TYPE_RECORD))

private theorem obj_heap {c : Spec.Ctx} {w o} (h : c.obj w = some o) : ∃ r, decode w = .heap r := by
  unfold Spec.Ctx.obj at h
  split at h
  · rename_i r hr; exact ⟨r, hr⟩
  · simp at h

/-! #### Classes and representations -/

/-- What a class promises about every value it is given to. -/
def ClassHolds (c : Spec.Ctx) (cls : Nat) (w : Spec.Word) : Prop :=
  match cls with
  | 1 => (decode w matches .number _)
  | 2 => (decode w matches .bool _)
  | 3 => ∃ s, c.text w s
  | 4 => ∃ n, c.obj w = some (.big n)
  | 5 => (decode w matches .undefined)
  | 6 => (decode w matches .null) ∨ (decode w matches .undefined)
  | 7 => ∃ r, decode w = .heap r
  | _ => True

private theorem other_holds {c w} : ClassHolds c CLS_OTHER w := by simp [ClassHolds, CLS_OTHER]

private theorem joinW {c w a b} (h : ClassHolds c a w ∨ ClassHolds c b w) : ClassHolds c (joinClass a b) w := by
  unfold joinClass
  split
  · rename_i e; simp only [beq_iff_eq] at e; subst e; exact h.elim id id
  · exact other_holds

private theorem meetW {c w a b} (ha : ClassHolds c a w) (hb : ClassHolds c b w) :
    ClassHolds c (meetClass a b) w := by
  unfold meetClass
  repeat' split
  all_goals assumption

private theorem foldl_join {c w} (f : TypeId → Nat) :
    ∀ (xs : List TypeId) acc, (ClassHolds c acc w ∨ ∃ x ∈ xs, ClassHolds c (f x) w) →
      ClassHolds c (xs.foldl (fun acc x => joinClass acc (f x)) acc) w
  | [], _, h => h.elim id (fun ⟨_, hx, _⟩ => by simp at hx)
  | x :: xs, acc, h => by
    simp only [List.foldl_cons]
    apply foldl_join f xs
    rcases h with h | ⟨y, hy, hf⟩
    · exact .inl (joinW (.inl h))
    · rcases List.mem_cons.mp hy with rfl | hy
      · exact .inl (joinW (.inr hf))
      · exact .inr ⟨y, hy, hf⟩

private theorem foldl_meet {c w} (f : TypeId → Nat) :
    ∀ (xs : List TypeId) acc, ClassHolds c acc w → (∀ x ∈ xs, ClassHolds c (f x) w) →
      ClassHolds c (xs.foldl (fun acc x => meetClass acc (f x)) acc) w
  | [], _, h, _ => h
  | x :: xs, acc, h, hs => by
    simp only [List.foldl_cons]
    exact foldl_meet f xs _ (meetW h (hs x (by simp))) (fun y hy => hs y (by simp [hy]))

private theorem litClass_holds {c w lit} {prev : (j : Nat) → j ≤ 0 → TypeId → Spec.Word → Prop}
    {R : TypeId → Spec.Word → Prop} (h : StepEntry c prev R w (.lit lit)) : ClassHolds c (litClass lit) w := by
  cases lit <;> simp only [litClass, ClassHolds, CLS_STRING, CLS_NUMBER, CLS_BOOLEAN, CLS_BIGINT, StepEntry] at h ⊢
  · exact ⟨_, h⟩
  · unfold Spec.Ctx.isNumber at h; split at h <;> simp_all
  · simp [h]
  · obtain ⟨n, hn, -⟩ := h; exact ⟨n, hn⟩

private theorem enumClass_cases (name : String) (ms : List EnumMemberValue) :
    enumClass name ms = CLS_OTHER ∨
    (enumClass name ms = CLS_NUMBER ∧ ∀ l ∈ enumLiterals name ms, litClass l = CLS_NUMBER) ∨
    (enumClass name ms = CLS_STRING ∧ ∀ l ∈ enumLiterals name ms, litClass l = CLS_STRING) := by
  unfold enumClass
  simp only []
  split
  · exact .inl rfl
  · split
    · rename_i hall
      exact .inr (.inl ⟨rfl, fun l hl => by
        simpa using (List.all_eq_true.mp hall) (litClass l) (List.mem_map.mpr ⟨l, hl, rfl⟩)⟩)
    · split
      · rename_i hall
        exact .inr (.inr ⟨rfl, fun l hl => by
          simpa using (List.all_eq_true.mp hall) (litClass l) (List.mem_map.mpr ⟨l, hl, rfl⟩)⟩)
      · exact .inl rfl

private theorem enumClass_holds {c w d name members} {prev : (j : Nat) → j ≤ 0 → TypeId → Spec.Word → Prop}
    {R : TypeId → Spec.Word → Prop}
    (h : StepEntry c prev R w (.enum d name members)) : ClassHolds c (enumClass name members) w := by
  obtain ⟨m, hm, hname, hv⟩ := h
  have hfilt : (name.isEmpty || m.name == name) = true := by
    rcases hname with rfl | rfl
    · rfl
    · simp
  have mem : memberLiteral m ∈ enumLiterals name members := by
    exact enumLiterals_member.mpr ⟨m, hm, hfilt, rfl⟩
  rcases enumClass_cases name members with e | ⟨e, all⟩ | ⟨e, all⟩ <;> rw [e]
  · exact other_holds
  · have := all _ mem
    cases m with
    | number nm x =>
      simp only [ClassHolds, CLS_NUMBER]
      simp only [Spec.Ctx.isNumber] at hv
      split at hv <;> simp_all
    | string nm x => simp [memberLiteral, litClass, CLS_STRING, CLS_NUMBER] at this
  · have := all _ mem
    cases m with
    | number nm x => simp [memberLiteral, litClass, CLS_STRING, CLS_NUMBER] at this
    | string nm x => exact ⟨x, hv⟩

private theorem classAt_zero (n : Nat) (ctx : GuardCtx) (path : List Int) {c w} :
    ClassHolds c (classAt n ctx path 0) w := by
  cases n with
  | zero => unfold classAt; exact other_holds
  | succ n => unfold classAt; simp only [beq_self_eq_true, Bool.true_or, ↓reduceIte]; exact other_holds

private theorem heap_of_object {ctx c tid w ms cs ks si ni fl}
    {prev : (j : Nat) → j ≤ 0 → TypeId → Spec.Word → Prop} {R : TypeId → Spec.Word → Prop}
    (ag : Agrees ctx c tid) (hnt : nonNullishTop ms cs ks si ni fl = false)
    (hr : rowNeedsValue (objectAdmits fl) = false)
    (h : StepEntry c prev R w (.object ms cs ks si ni fl)) : ∃ r, decode w = .heap r := by
  rcases h with ⟨hc, hk, hf, -⟩ | ⟨-, -, ha⟩ | ⟨⟨o, ho, -⟩, -⟩
  · simp only [nonNullishTop, OBJ_FLAG_NONNULLISH_TOP, hc, hk, List.isEmpty_nil, Bool.and_self, Bool.true_and,
      Bool.or_eq_false_iff, bne_eq_false_iff_eq] at hnt
    exact absurd hnt.1 hf
  · rcases ag.admits ((fl >>> 3) &&& 15) w ha with ⟨-, s, hs⟩ | ⟨m, -⟩ | ⟨m, -⟩ | ⟨m, -⟩
    · exact obj_heap hs
    all_goals simp_all [rowNeedsValue, objectAdmits, OBJ_ADMITS_SHIFT]
  · exact obj_heap ho

private theorem iface_heap {ctx c tid w t d args mask} (ag : Agrees ctx c tid)
    (he : c.types t = some (.iface d args mask)) (hr : rowNeedsValue mask = false)
    (htop : bodyIsTop ctx (ctx.ifaceBody d) = false)
    (h : c.admits mask w ∨ ∃ b, c.expandIface d args = some b ∧ Denotes c b w) : ∃ r, decode w = .heap r := by
  rcases h with a | ⟨b, e1, e2⟩
  · rcases ag.admits mask w a with ⟨-, s, hs⟩ | ⟨m, -⟩ | ⟨m, -⟩ | ⟨m, -⟩
    · exact obj_heap hs
    all_goals simp_all [rowNeedsValue]
  · have := ag.iface d args b w e1 e2
    revert this
    cases hb : ctx.ifaceBody d with
    | none => rintro ⟨o, ho, -⟩; exact obj_heap ho
    | some body =>
      rintro ⟨be, hbody, hshape⟩
      cases be
      all_goals try exact hshape.elim
      case func sigs =>
        obtain ⟨_, ho⟩ := hshape; exact obj_heap ho
      case object ms cs ks si ni fl =>
        have hnt : nonNullishTop ms cs ks si ni fl = false := by
          simpa [bodyIsTop, hb, ag.types, hbody] using htop
        have hadm := ag.bodyAdmits t d args mask b body ms cs ks si ni fl he e1 hb hbody hr
        rcases hshape with ⟨hc, hk, hf, -⟩ | ⟨-, -, ha⟩ | ⟨⟨o, ho, -⟩, -⟩
        · simp only [nonNullishTop, OBJ_FLAG_NONNULLISH_TOP, hc, hk, List.isEmpty_nil, Bool.and_self, Bool.true_and,
            Bool.or_eq_false_iff, bne_eq_false_iff_eq] at hnt
          exact absurd hnt.1 hf
        · rcases ag.admits ((fl >>> 3) &&& 15) w ha with ⟨-, s, hs⟩ | ⟨m, -⟩ | ⟨m, -⟩ | ⟨m, -⟩
          · exact obj_heap hs
          all_goals simp_all [rowNeedsValue, objectAdmits, OBJ_ADMITS_SHIFT]
        · exact obj_heap ho

private theorem classAt_safe {ctx c tid} (ag : Agrees ctx c tid) :
    ∀ n path (t : TypeId) w, Denotes c t w → ClassHolds c (classAt n ctx path t) w := by
  intro n
  induction n with
  | zero => intro path t w _; unfold classAt; exact other_holds
  | succ n ih =>
    intro path t w hd
    obtain ⟨-, e, he, -⟩ := denotes_step1 hd
    have hs := (denotes_unfold_entry hd he).2
    unfold classAt
    split
    · exact other_holds
    simp only [ag.types, he]
    cases e
    case never => exact hs.elim
    case unknown => exact other_holds
    case void => simpa [ClassHolds, CLS_VOID] using hs
    case undefined => simp [ClassHolds, CLS_NULLISH]; exact .inr hs
    case null => simp [ClassHolds, CLS_NULLISH]; exact .inl hs
    case number => simpa [ClassHolds, CLS_NUMBER] using hs
    case boolean => simpa [ClassHolds, CLS_BOOLEAN] using hs
    case string => simpa [ClassHolds, CLS_STRING] using hs
    case template => obtain ⟨s, hs, -⟩ := hs; exact ⟨s, hs⟩
    case bigint => simpa [ClassHolds, CLS_BIGINT] using hs
    case array => obtain ⟨xs, hx, -⟩ := hs; exact obj_heap hx
    case func => obtain ⟨⟨props, hx⟩, -⟩ := hs; exact obj_heap hx
    case objectKw => obtain ⟨o, ho, -⟩ := hs; exact obj_heap ho
    case «class» => obtain ⟨cls, targs, props, proj, ho, -⟩ := hs; exact obj_heap ho
    case tuple => obtain ⟨xs, hx, -⟩ := hs; exact obj_heap hx
    case lit lit => exact litClass_holds hs
    case tparam o i bound d =>
      rcases hs with rfl | hb
      · exact classAt_zero n ctx _
      · exact ih _ _ _ hb
    case delayed spec r =>
      simp only []
      split
      · exact ih _ _ _ hs
      · exact other_holds
    case enum d name ms => exact enumClass_holds hs
    case object ms cs ks si ni fl =>
      simp only []
      split
      · exact other_holds
      · rename_i hc
        simp only [Bool.or_eq_true, not_or, Bool.not_eq_true] at hc
        exact heap_of_object ag hc.1 hc.2 hs
    case iface d args mask =>
      simp only []
      split
      · exact other_holds
      · rename_i hc
        simp only [Bool.or_eq_true, not_or, Bool.not_eq_true] at hc
        exact iface_heap ag he hc.1.2 hc.2 hs
    case union ms =>
      obtain ⟨m, hm, hmd⟩ := hs
      cases ms with
      | nil => simp at hm
      | cons x rest =>
        simp only []
        apply foldl_join
        rcases List.mem_cons.mp hm with rfl | hm
        · exact .inl (ih _ _ _ hmd)
        · exact .inr ⟨m, hm, ih _ _ _ hmd⟩
    case intersection ms =>
      cases ms with
      | nil => exact other_holds
      | cons x rest =>
        simp only []
        exact foldl_meet _ _ _ (ih _ _ _ (hs x (by simp))) (fun y hy => ih _ _ _ (hs y (by simp [hy])))
    case machine k =>
      simp only []
      split
      · rename_i hk
        simp only [Bool.or_eq_true, beq_iff_eq, MACH_I32, MACH_U32, MACH_F32] at hk
        simp only [ClassHolds, CLS_NUMBER]
        rcases hk with (rfl | rfl) | rfl
        · simp only [StepEntry, Spec.Ctx.isNumber] at hs; revert hs; cases decode w <;> simp
        · simp only [StepEntry, Spec.Ctx.isNumber] at hs; revert hs; cases decode w <;> simp
        · simpa [StepEntry] using hs
      · exact other_holds
    all_goals exact other_holds

/-- `classOf_safe`: every value of `t` belongs to its class. -/
theorem guardClassOf_safe {ctx c tid} (ag : Agrees ctx c tid) {t : TypeId} {w}
    (h : Denotes c t w) : ClassHolds c (guardClassOf ctx t) w := by
  unfold guardClassOf
  simp only [show ¬ ((t : Int) < 0) by omega, ↓reduceIte]
  exact classAt_safe ag _ _ _ _ h

/-- What a representation can hold. -/
def RepHolds (c : Spec.Ctx) (rep : Nat) (w : Spec.Word) : Prop :=
  match rep with
  | 1 => (decode w matches .undefined)
  | 2 => (decode w matches .bool _)
  | 3 => c.isNumber w fun n => (n.floor == n) = true ∧ (-2147483648 : Float) ≤ n ∧ n ≤ 2147483647
  | 4 | 6 => (decode w matches .number _)
  | 5 => ∃ bits, c.obj w = some (.i64Box bits)
  | 8 => ∃ r, decode w = .heap r
  | 11 => c.isNumber w fun n => (n.floor == n) = true ∧ (0 : Float) ≤ n ∧ n ≤ 4294967295
  | _ => True

private theorem classRep_holds {c w cls} (h : ClassHolds c cls w) : RepHolds c (classRep cls) w := by
  unfold classRep
  by_cases h1 : cls = CLS_NUMBER
  · subst h1; simpa [RepHolds, ClassHolds, REP_F64, CLS_NUMBER] using h
  by_cases h2 : cls = CLS_BOOLEAN
  · subst h2; simpa [RepHolds, ClassHolds, REP_BOOL, CLS_BOOLEAN, CLS_NUMBER] using h
  by_cases h3 : cls = CLS_STRING
  · subst h3
    simp only [ClassHolds, CLS_STRING] at h
    obtain ⟨s, hs⟩ := h
    simpa [RepHolds, REP_REF, CLS_STRING, CLS_NUMBER, CLS_BOOLEAN] using obj_heap hs
  by_cases h4 : cls = CLS_OBJECT
  · subst h4; simpa [RepHolds, ClassHolds, REP_REF, CLS_OBJECT, CLS_STRING, CLS_NUMBER, CLS_BOOLEAN] using h
  by_cases h5 : cls = CLS_VOID
  · subst h5; simpa [RepHolds, ClassHolds, REP_VOID, CLS_VOID, CLS_OBJECT, CLS_STRING, CLS_NUMBER, CLS_BOOLEAN] using h
  simp [h1, h2, h3, h4, h5, RepHolds, REP_VALUE]

/-- `repOfType_safe`: the representation of `t` holds every value of `t`. -/
theorem guardRepOf_safe {ctx c tid} (ag : Agrees ctx c tid) {t : TypeId} {w}
    (h : Denotes c t w) : RepHolds c (guardRepOf ctx t) w := by
  obtain ⟨-, e, he, hs⟩ := denotes_step1 h
  have hclass := classRep_holds (guardClassOf_safe ag h)
  have n1 : ((t : Int) == MTY_I32) = false := by simp [MTY_I32] <;> omega
  have n2 : ((t : Int) == MTY_INT) = false := by simp [MTY_INT] <;> omega
  unfold guardRepOf
  by_cases tp : (0 : Int) < t
  · simp only [tp, ↓reduceIte, ag.types, he]
    cases e <;> simp only [entryRep, n1, n2, Bool.false_eq_true, ↓reduceIte]
    all_goals first | exact hclass | skip
    · simp [StepEntry] at hs
    · rename_i k
      simp only [StepEntry, MACH_I32, MACH_U32, MACH_I64, MACH_F32, REP_I32, REP_U32, REP_I64, REP_F32, REP_VALUE] at hs ⊢
      by_cases hk1 : k = 1
      · subst hk1; simpa [RepHolds] using hs
      by_cases hk5 : k = 5
      · subst hk5; simpa [RepHolds] using hs
      by_cases hk2 : k = 2
      · subst hk2; simpa [RepHolds, hk1] using hs
      by_cases hk3 : k = 3
      · subst hk3; simpa [RepHolds, hk1, hk2] using hs
      simp [RepHolds, hk1, hk5, hk2, hk3]
    · obtain ⟨_, ho, -⟩ := hs; exact obj_heap ho
  · simp only [tp, ↓reduceIte, n1, n2, Bool.false_eq_true]
    exact hclass

/-! #### Reference kinds, nullability, array storage -/

/-- What a reference-check kind promises: a string, array storage, a closure; `REFK_HEAP` promises nothing more. -/
def RefKindHolds (c : Spec.Ctx) (k : Nat) (w : Spec.Word) : Prop :=
  match k with
  | 1 => ∃ s, c.text w s
  | 2 => ∃ xs, c.obj w = some (.array xs)
  | 3 => ∃ props, c.obj w = some (.closure props)
  | _ => True

private theorem heap_kind {c w} : RefKindHolds c REFK_HEAP w := by simp [RefKindHolds, REFK_HEAP]

private theorem refKindAt_safe {ctx c tid} (ag : Agrees ctx c tid) :
    ∀ n (t : TypeId) w, Denotes c t w → RefKindHolds c (refKindAt n ctx t) w := by
  intro n
  induction n with
  | zero => intro t w _; unfold refKindAt; exact heap_kind
  | succ n ih =>
    intro t w hd
    obtain ⟨-, e, he, -⟩ := denotes_step1 hd
    have hs := (denotes_unfold_entry hd he).2
    unfold refKindAt
    simp only [show ¬ ((t : Int) < 0) by omega, ↓reduceIte]
    split
    · exact heap_kind
    simp only [ag.types, he]
    cases e
    case string => simpa [RefKindHolds, REFK_STRING] using hs
    case template => obtain ⟨s, hs, -⟩ := hs; exact ⟨s, hs⟩
    case lit lit =>
      cases lit
      case string s => exact ⟨s, hs⟩
      all_goals exact heap_kind
    case enum d name ms =>
      simp only []
      split
      · rename_i hall
        simp only [Bool.and_eq_true, Bool.not_eq_true', List.isEmpty_eq_false_iff, List.all_eq_true] at hall
        obtain ⟨m, hm, -, hv⟩ := hs
        have := hall.2 m hm
        cases m
        · simp at this
        · exact ⟨_, hv⟩
      · exact heap_kind
    case array => obtain ⟨xs, hx, -⟩ := hs; exact ⟨xs, hx⟩
    case tuple => obtain ⟨xs, hx, -⟩ := hs; exact ⟨xs, hx⟩
    case func => exact hs.1
    case object ms cs ks si ni fl =>
      simp only []
      split
      · rename_i hsig
        show ∃ props, c.obj w = some (.closure props)
        simp only [Bool.or_eq_true, Bool.not_eq_true', List.isEmpty_eq_false_iff] at hsig
        rcases hs with ⟨hc, hk, -⟩ | ⟨hc, hk, -⟩ | ⟨-, -, hcall, hctor, -⟩
        · rcases hsig with h | h <;> exact absurd (by assumption) h
        · rcases hsig with h | h <;> exact absurd (by assumption) h
        · rcases hsig with hc | hk
          · exact (hcall.resolve_left hc).1
          · exact (hctor.resolve_left hk).1
      · exact heap_kind
    case delayed spec r =>
      simp only []
      split
      · exact ih _ _ hs
      · exact heap_kind
    case union ms =>
      obtain ⟨m, hm, hmd⟩ := hs
      cases ms with
      | nil => simp at hm
      | cons x rest =>
        simp only []
        split
        · rename_i hall
          rcases List.mem_cons.mp hm with rfl | hm
          · exact ih _ _ hmd
          · have := (List.all_eq_true.mp hall) m hm
            simp only [beq_iff_eq] at this
            rw [← this]; exact ih _ _ hmd
        · exact heap_kind
    case intersection ms =>
      simp only []
      have pick : ∀ k, (ms.map fun m => refKindAt n ctx (m : TypeId)).contains k = true →
          RefKindHolds c k w := by
        intro k hk
        obtain ⟨m, hm, rfl⟩ := List.mem_map.mp (List.contains_iff_mem.mp hk)
        exact ih _ _ (hs m hm)
      repeat' split
      all_goals first | exact pick _ (by assumption) | exact heap_kind
    all_goals exact heap_kind

/-- `refKindOf` is safe: a value of `t` passes the tag check its kind names. -/
theorem guardRefKindOf_safe {ctx c tid} (ag : Agrees ctx c tid) {t : TypeId} {w}
    (h : Denotes c t w) : RefKindHolds c (guardRefKindOf ctx t) w :=
  refKindAt_safe ag _ _ _ h

private theorem heap_not_nullish {w r} (h : decode w = .heap r) :
    ¬ ((decode w matches .null) ∨ (decode w matches .undefined)) := by simp [h]

private theorem obj_not_nullish {c : Spec.Ctx} {w o} (h : c.obj w = some o) :
    ¬ ((decode w matches .null) ∨ (decode w matches .undefined)) :=
  let ⟨_, hr⟩ := obj_heap h; heap_not_nullish hr

private theorem num_not_nullish {w} (h : (decode w matches .number _) = true) :
    ¬ ((decode w matches .null) ∨ (decode w matches .undefined)) := by
  revert h; cases decode w <;> simp

private theorem isNumber_not_nullish {c : Spec.Ctx} {w p} (h : c.isNumber w p) :
    ¬ ((decode w matches .null) ∨ (decode w matches .undefined)) := by
  unfold Spec.Ctx.isNumber at h
  split at h
  · rename_i hn; simp [hn]
  · exact h.elim

private theorem object_not_nullish {ctx c tid w ms cs ks si ni fl}
    {prev : (j : Nat) → j ≤ 0 → TypeId → Spec.Word → Prop} {R : TypeId → Spec.Word → Prop}
    (ag : Agrees ctx c tid) (h : StepEntry c prev R w (.object ms cs ks si ni fl)) :
    ¬ ((decode w matches .null) ∨ (decode w matches .undefined)) := by
  rcases h with ⟨-, -, -, hnn⟩ | ⟨-, -, ha⟩ | ⟨⟨o, ho, -⟩, -⟩
  · revert hnn; cases decode w <;> simp
  · rcases ag.admits ((fl >>> 3) &&& 15) w ha with ⟨-, s, hs⟩ | ⟨-, hn⟩ | ⟨-, hb⟩ | ⟨-, n, hn⟩
    · exact obj_not_nullish hs
    · exact num_not_nullish hn
    · revert hb; cases decode w <;> simp
    · exact obj_not_nullish hn
  · exact obj_not_nullish ho

private theorem iface_not_nullish {ctx c tid w d args mask} (ag : Agrees ctx c tid)
    (h : c.admits mask w ∨ ∃ b, c.expandIface d args = some b ∧ Denotes c b w) :
    ¬ ((decode w matches .null) ∨ (decode w matches .undefined)) := by
  rcases h with a | ⟨b, e1, e2⟩
  · rcases ag.admits mask w a with ⟨-, s, hs⟩ | ⟨-, hn⟩ | ⟨-, hb⟩ | ⟨-, n, hn⟩
    · exact obj_not_nullish hs
    · exact num_not_nullish hn
    · revert hb; cases decode w <;> simp
    · exact obj_not_nullish hn
  · have := ag.iface d args b w e1 e2
    revert this
    cases hb : ctx.ifaceBody d with
    | none => rintro ⟨o, ho, -⟩; exact obj_not_nullish ho
    | some body =>
      rintro ⟨be, _, hshape⟩
      cases be
      all_goals try exact hshape.elim
      case func sigs =>
        obtain ⟨_, ho⟩ := hshape; exact obj_not_nullish ho
      case object ms cs ks si ni fl =>
        rcases hshape with ⟨-, -, -, hnn⟩ | ⟨-, -, ha⟩ | ⟨⟨o, ho, -⟩, -⟩
        · revert hnn; cases decode w <;> simp
        · rcases ag.admits _ w ha with ⟨-, s, hs⟩ | ⟨-, hn⟩ | ⟨-, hbl⟩ | ⟨-, n, hn⟩
          · exact obj_not_nullish hs
          · exact num_not_nullish hn
          · revert hbl; cases decode w <;> simp
          · exact obj_not_nullish hn
        · exact obj_not_nullish ho

private theorem nullishAt_complete {ctx c tid} (ag : Agrees ctx c tid) :
    ∀ n (t : TypeId) w, Denotes c t w → ((decode w matches .null) ∨ (decode w matches .undefined)) →
      nullishAt n ctx t = true := by
  intro n
  induction n with
  | zero => intro t w _ _; unfold nullishAt; rfl
  | succ n ih =>
    intro t w hd hn
    obtain ⟨-, e, he, -⟩ := denotes_step1 hd
    have hs := (denotes_unfold_entry hd he).2
    unfold nullishAt
    have m1 : ((t : Int) == MTY_NULL || (t : Int) == MTY_UNDEFINED || (t : Int) == MTY_VOID) = false := by
      simp [MTY_NULL, MTY_UNDEFINED, MTY_VOID] <;> omega
    simp only [m1, Bool.false_eq_true, ↓reduceIte, show ¬ ((t : Int) < 0) by omega]
    split
    · rfl
    simp only [ag.types, he]
    cases e
    case number => exact absurd hn (num_not_nullish hs)
    case boolean => simp only [StepEntry] at hs; revert hs hn; cases decode w <;> simp
    case string => obtain ⟨s, hs⟩ := hs; exact absurd hn (obj_not_nullish hs)
    case bigint => obtain ⟨b, hs⟩ := hs; exact absurd hn (obj_not_nullish hs)
    case lit lit =>
      cases lit
      case string s => exact absurd hn (obj_not_nullish hs)
      case number x => exact absurd hn (isNumber_not_nullish (c := c) hs)
      case boolean b => simp only [StepEntry] at hs; simp [hs] at hn
      case bigint s => obtain ⟨b, hb, -⟩ := hs; exact absurd hn (obj_not_nullish hb)
    case template => obtain ⟨s, hs, -⟩ := hs; exact absurd hn (obj_not_nullish hs)
    case enum d name ms =>
      obtain ⟨m, -, -, hv⟩ := hs
      cases m
      · exact absurd hn (isNumber_not_nullish (c := c) hv)
      · exact absurd hn (obj_not_nullish hv)
    case «class» => obtain ⟨cls, targs, props, proj, ho, -⟩ := hs; exact absurd hn (obj_not_nullish ho)
    case tuple => obtain ⟨xs, hx, -⟩ := hs; exact absurd hn (obj_not_nullish hx)
    case object => exact absurd hn (object_not_nullish ag hs)
    case objectKw => obtain ⟨o, ho, -⟩ := hs; exact absurd hn (obj_not_nullish ho)
    case iface => exact absurd hn (iface_not_nullish ag hs)
    case box => obtain ⟨_, ho, -⟩ := hs; exact absurd hn (obj_not_nullish ho)
    case machine k =>
      simp only [StepEntry] at hs
      split at hs
      · exact absurd hn (isNumber_not_nullish (c := c) hs)
      · split at hs
        · obtain ⟨_, hb⟩ := hs; exact absurd hn (obj_not_nullish hb)
        · split at hs
          · exact absurd hn (num_not_nullish hs)
          · split at hs
            · exact absurd hn (isNumber_not_nullish (c := c) hs)
            · exact hs.elim
    case union ms =>
      obtain ⟨m, hm, hmd⟩ := hs
      exact List.any_eq_true.mpr ⟨m, hm, ih _ _ hmd hn⟩
    case delayed spec r =>
      simp only []
      split
      · exact ih _ _ hs hn
      · rfl
    all_goals rfl

def NullishCovered (c : Spec.Ctx) (t : TypeId) (admits : Bool) : Prop :=
  ∀ w, Denotes c t w → ((decode w matches .null) ∨ (decode w matches .undefined)) → admits = true

/-- `admitsNullish` is complete: when null or undefined is a value of `t`, it answers true. -/
theorem nullish_covered {ctx c tid} (ag : Agrees ctx c tid) (t : TypeId) :
    NullishCovered c t (guardAdmitsNullish ctx t) :=
  fun w hd hn => nullishAt_complete ag _ t w hd hn

private theorem arrayLikeAt_safe {ctx c tid} (ag : Agrees ctx c tid) :
    ∀ n (t : TypeId) w, arrayLikeAt n ctx t = true → Denotes c t w → ∃ xs, c.obj w = some (.array xs) := by
  intro n
  induction n with
  | zero => intro t w h _; unfold arrayLikeAt at h; simp at h
  | succ n ih =>
    intro t w ha hd
    obtain ⟨-, e, he, -⟩ := denotes_step1 hd
    have hs := (denotes_unfold_entry hd he).2
    unfold arrayLikeAt at ha
    split at ha
    · simp at ha
    simp only [ag.types, he] at ha
    cases e
    case array => obtain ⟨xs, hx, -⟩ := hs; exact ⟨xs, hx⟩
    case tuple => obtain ⟨xs, hx, -⟩ := hs; exact ⟨xs, hx⟩
    case delayed spec r =>
      simp only [Bool.and_eq_true, bne_iff_ne, ne_eq] at ha
      exact ih _ _ ha.2 hs
    case union ms =>
      simp only [Bool.and_eq_true, List.all_eq_true] at ha
      obtain ⟨m, hm, hmd⟩ := hs
      exact ih _ _ (ha.2 m hm) hmd
    case intersection ms =>
      simp only [Bool.and_eq_true, List.any_eq_true] at ha
      obtain ⟨m, hm, hma⟩ := ha.1
      exact ih _ _ hma (hs m hm)
    all_goals simp at ha

def ArraySound (c : Spec.Ctx) (t : TypeId) (array : Bool) : Prop :=
  array = true → ∀ w, Denotes c t w → ∃ xs, c.obj w = some (.array xs)

/-- `isArrayLike` is safe: every value of an array-like type is an array object. -/
theorem array_sound {ctx c tid} (ag : Agrees ctx c tid) (t : TypeId) :
    ArraySound c t (guardIsArrayLike ctx t) :=
  fun ha w hd => arrayLikeAt_safe ag _ t w ha hd

/-! #### Atom sets -/

/-- What one guard atom accepts (the emitter's predicates, `emit/functions/m5-type-check.ts` `atomsPredicate`). -/
def FlagHolds (c : Spec.Ctx) (w : Spec.Word) : GuardFlag → Prop
  | .any => True
  | .nul => (decode w matches .null)
  | .undef => (decode w matches .undefined)
  | .num => (decode w matches .number _)
  | .bool => (decode w matches .bool _)
  | .str => ∃ s, c.text w s
  | .arr => ∃ xs, c.obj w = some (.array xs)
  | .fn => ∃ props, c.obj w = some (.closure props)
  | .obj => ∃ o, c.obj w = some o ∧ (match o with | .big _ | .i64Box _ => False | _ => True)
  | .nonPrimitive => NonPrimitiveObj c w
  | .heap => ∃ r, decode w = .heap r

/-- A row accepts a word through one of its atoms. A tuple atom is read at this level as array storage and an
intersection atom as membership in every member type. This is a source-level projection. The operational
semantics in `GuardAdmission.lean` expands children under their stored paths and checks cell layouts. -/
def RowAccepts (c : Spec.Ctx) (tid : Spec.Word → Nat → Prop) (g : GuardAtoms) (w : Spec.Word) : Prop :=
  (∃ f ∈ g.flags, FlagHolds c w f) ∨ (∃ l ∈ g.literals, StepEntry c (fun j (_ : j ≤ 0) => DenotesK j c) (DenotesK 1 c) w (.lit l)) ∨
  (∃ d ∈ g.classes, ∃ cls targs props, c.obj w = some (.record cls targs props) ∧ c.isSubclassOf cls d = true) ∨
  (∃ k ∈ g.typeIds, tid w k) ∨ (∃ _tp ∈ g.tuples, ∃ xs, c.obj w = some (.array xs)) ∨
  (∃ i ∈ g.intersections, ∀ m ∈ i.members, ∃ n : TypeId, m = n ∧ Denotes c n w)

private theorem flag_row {c tid w f fs} (hm : f ∈ fs) (hf : FlagHolds c w f) : RowAccepts c tid (atomsWith fs) w :=
  .inl ⟨f, hm, hf⟩

private theorem mem_dedup {α} [BEq α] [LawfulBEq α] {x : α} {a b : List α} (h : x ∈ a ∨ x ∈ b) :
    x ∈ a ++ b.filter (fun y => !a.contains y) := by
  by_cases ha : x ∈ a
  · exact List.mem_append_left _ ha
  · rcases h with h | h
    · exact absurd h ha
    · exact List.mem_append_right _ (List.mem_filter.mpr ⟨h, by simp [ha]⟩)

private theorem merge_errors {a b : GuardAtoms} (h : (mergeAtoms a b).errors = []) :
    a.errors = [] ∧ b.errors = [] := by
  simpa [mergeAtoms] using h

private theorem merge_accepts {c tid w} {a b : GuardAtoms} (h : RowAccepts c tid a w ∨ RowAccepts c tid b w) :
    RowAccepts c tid (mergeAtoms a b) w := by
  unfold RowAccepts mergeAtoms
  rcases h with h | h <;>
  rcases h with ⟨f, hf, h⟩ | ⟨f, hf, h⟩ | ⟨f, hf, h⟩ | ⟨f, hf, h⟩ | ⟨f, hf, h⟩ | ⟨f, hf, h⟩
  all_goals first
    | exact .inl ⟨f, by simp [hf], h⟩
    | exact .inr (.inl ⟨f, by simp [hf], h⟩)
    | exact .inr (.inr (.inl ⟨f, mem_dedup (by simp [hf]), h⟩))
    | exact .inr (.inr (.inr (.inl ⟨f, mem_dedup (by simp [hf]), h⟩)))
    | exact .inr (.inr (.inr (.inr (.inl ⟨f, by simp [hf], h⟩))))
    | exact .inr (.inr (.inr (.inr (.inr ⟨f, by simp [hf], h⟩))))

private theorem foldl_merge_errors (f : TypeId → GuardAtoms) :
    ∀ (xs : List TypeId) init, (xs.foldl (fun acc m => mergeAtoms acc (f m)) init).errors = [] →
      init.errors = [] ∧ ∀ m ∈ xs, (f m).errors = []
  | [], _, h => ⟨h, by simp⟩
  | x :: xs, init, h => by
    obtain ⟨h1, h2⟩ := foldl_merge_errors f xs _ h
    obtain ⟨h3, h4⟩ := merge_errors h1
    exact ⟨h3, fun m hm => (List.mem_cons.mp hm).elim (· ▸ h4) (h2 m)⟩

private theorem foldl_merge_accepts {c tid w} (f : TypeId → GuardAtoms) :
    ∀ (xs : List TypeId) init, (RowAccepts c tid init w ∨ ∃ m ∈ xs, RowAccepts c tid (f m) w) →
      RowAccepts c tid (xs.foldl (fun acc m => mergeAtoms acc (f m)) init) w
  | [], _, h => h.elim id (fun ⟨_, hm, _⟩ => by simp at hm)
  | x :: xs, init, h => by
    apply foldl_merge_accepts f xs
    rcases h with h | ⟨m, hm, hf⟩
    · exact .inl (merge_accepts (.inl h))
    · rcases List.mem_cons.mp hm with rfl | hm
      · exact .inl (merge_accepts (.inr hf))
      · exact .inr ⟨m, hm, hf⟩

private theorem admit_accepts {ctx c tid w mask} (ag : Agrees ctx c tid) (h : c.admits mask w) :
    RowAccepts c tid (admitAtoms mask) w := by
  rcases ag.admits mask w h with ⟨m, s, hs⟩ | ⟨m, hn⟩ | ⟨m, hb⟩ | ⟨m, n, hn⟩
  · exact .inl ⟨.str, by simp [admitAtoms, flagIf, m], ⟨s, hs⟩⟩
  · exact .inl ⟨.num, by simp [admitAtoms, flagIf, m], hn⟩
  · exact .inl ⟨.bool, by simp [admitAtoms, flagIf, m], hb⟩
  · exact .inr (.inr (.inr (.inl ⟨TYPE_BIGINT, by simp [admitAtoms, m], ag.bigint w n hn⟩)))

private theorem atomsAt_zero {ctx c tid w} (n : Nat) (path : List Int) (h : (atomsAt n ctx path 0).errors = []) :
    RowAccepts c tid (atomsAt n ctx path 0) w := by
  cases n with
  | zero => unfold atomsAt at h; simp [atomsError] at h
  | succ n => unfold atomsAt; simp only [beq_self_eq_true, Bool.true_or, ↓reduceIte]; exact flag_row (f := .any) (by simp) trivial

private theorem error_row {reason : String} (h : (atomsError reason).errors = []) : False := by
  simp [atomsError] at h

private theorem atomsAt_bodyShape {ctx c tid n path body w} (ag : Agrees ctx c tid)
    (hp : Spec.Proper w) (hb : BodyShapeHolds c body w) (hr : (atomsAt n ctx path body).errors = []) :
    RowAccepts c tid (atomsAt n ctx path body) w := by
  cases n with
  | zero => unfold atomsAt at hr; exact (error_row hr).elim
  | succ n =>
    unfold atomsAt at hr ⊢
    split
    · exact flag_row (f := .any) (by simp) trivial
    rename_i np
    obtain ⟨be, hbe, hshape⟩ := hb
    simp only [np, Bool.false_eq_true, ↓reduceIte, ag.types, hbe] at hr ⊢
    cases be
    all_goals try exact hshape.elim
    case func sigs =>
      exact flag_row (f := .fn) (by simp) hshape
    case object ms cs ks si ni fl =>
      rcases hshape with ⟨hc, hk, hf, hnn⟩ | ⟨-, -, ha⟩ | ⟨⟨o, ho, hnp⟩, hcall, hctor⟩
      · apply merge_accepts; left
        have hsig : (!cs.isEmpty || !ks.isEmpty) = false := by simp [hc, hk]
        have htop : nonNullishTop ms cs ks si ni fl = true := by
          simp only [nonNullishTop, OBJ_FLAG_NONNULLISH_TOP, hc, hk, List.isEmpty_nil, Bool.and_self, Bool.true_and,
            Bool.or_eq_true, bne_iff_ne, ne_eq]
          exact .inl hf
        simp only [hsig, htop, Bool.false_eq_true, ↓reduceIte]
        unfold Spec.Proper at hp
        cases hdw : decode w
        · simp [hdw] at hnn
        · simp [hdw] at hnn
        · exact flag_row (f := .bool) (by simp) (by show (decode w matches .bool _) = true; rw [hdw])
        · simp [hdw] at hp
        · simp [hdw] at hp
        · exact flag_row (f := .heap) (by simp) ⟨_, hdw⟩
        · exact flag_row (f := .num) (by simp) (by show (decode w matches .number _) = true; rw [hdw])
        · simp [hdw] at hp
      · exact merge_accepts (.inr (by simpa [objectAdmits, OBJ_ADMITS_SHIFT] using admit_accepts ag ha))
      · apply merge_accepts
        left
        split
        · rename_i hsig
          simp only [Bool.or_eq_true, Bool.not_eq_true', List.isEmpty_eq_false_iff] at hsig
          refine flag_row (f := .fn) (by simp) ?_
          rcases hsig with hc | hk
          · exact hcall.resolve_left hc
          · exact hctor.resolve_left hk
        · split
          · exact flag_row (f := .heap) (by simp) (obj_heap ho)
          · refine flag_row (f := .obj) (by simp) ⟨o, ho, ?_⟩
            cases o <;> simp_all

private theorem atomsAt_complete {ctx c tid} (ag : Agrees ctx c tid) :
    ∀ n path (t : TypeId) w,
      Denotes c t w → (atomsAt n ctx path t).errors = [] →
      RowAccepts c tid (atomsAt n ctx path t) w := by
  intro n
  induction n with
  | zero => intro path t w _ hr; unfold atomsAt at hr; exact (error_row hr).elim
  | succ n ih =>
    intro path t w hd hr
    obtain ⟨hp, e, he, -⟩ := denotes_step1 hd
    have hs := (denotes_unfold_entry hd he).2
    unfold atomsAt at hr ⊢
    split
    · exact flag_row (f := .any) (by simp) trivial
    rename_i np
    simp only [np, Bool.false_eq_true, ↓reduceIte, ag.types, he] at hr ⊢
    have entry := (ag.types t).trans he
    cases e
    case never => exact hs.elim
    case unknown => exact flag_row (f := .any) (by simp) trivial
    case void => exact flag_row (f := .undef) (by simp) hs
    case undefined => exact flag_row (f := .undef) (by simp) hs
    case null => exact flag_row (f := .nul) (by simp) hs
    case number => exact flag_row (f := .num) (by simp) hs
    case boolean => exact flag_row (f := .bool) (by simp) hs
    case string => exact flag_row (f := .str) (by simp) hs
    case template => obtain ⟨s, hs, -⟩ := hs; exact flag_row (f := .str) (by simp) ⟨s, hs⟩
    case bigint =>
      obtain ⟨b, hb⟩ := hs
      exact .inr (.inr (.inr (.inl ⟨TYPE_BIGINT, by simp [atomsTypeIds], ag.bigint w b hb⟩)))
    case array => obtain ⟨xs, hx, -⟩ := hs; exact flag_row (f := .arr) (by simp) ⟨xs, hx⟩
    case func => exact flag_row (f := .fn) (by simp) hs.1
    case objectKw => exact flag_row (f := .nonPrimitive) (by simp) hs
    case lit lit => exact .inr (.inl ⟨lit, by simp, hs⟩)
    case enum d name ms =>
      have hclass := enumClass_holds (c := c) hs
      obtain ⟨m, hm, hname, hv⟩ := hs
      have hfilt : (name.isEmpty || m.name == name) = true := by
        rcases hname with rfl | rfl
        · rfl
        · simp
      simp only []
      split
      · rename_i whole
        simp only [Bool.and_eq_true, beq_iff_eq] at whole
        rw [whole.2] at hclass
        exact flag_row (f := .num) (by simp) (by simpa [ClassHolds, CLS_NUMBER, FlagHolds] using hclass)
      refine .inr (.inl ⟨memberLiteral m, ?_, ?_⟩)
      · exact enumLiterals_member.mpr ⟨m, hm, hfilt, rfl⟩
      · cases m <;> exact hv
    case tparam o i bound d =>
      rcases hs with rfl | hb
      · exact atomsAt_zero n _ hr
      · exact ih _ _ _ hb hr
    case delayed spec r =>
      simp only [] at hr ⊢
      split
      · rename_i hrz
        simp only [hrz, ↓reduceIte] at hr
        exact ih _ _ _ hs hr
      · rename_i hrz
        simp only [bne_iff_ne, ne_eq, Decidable.not_not] at hrz
        subst hrz
        obtain ⟨-, e', he', -⟩ := denotes_step1 hs
        rw [ag.noType] at he'
        cases he'
    case union ms =>
      obtain ⟨m, hm, hmd⟩ := hs
      have errs := foldl_merge_errors (fun m => atomsAt n ctx (↑t :: path) ↑m) ms _ hr
      exact foldl_merge_accepts _ ms _ (.inr ⟨m, hm, ih _ _ _ hmd (errs.2 m hm)⟩)
    case intersection ms =>
      simp only []
      refine .inr (.inr (.inr (.inr (.inr ⟨_, List.mem_singleton_self _, fun m hm => ?_⟩))))
      obtain ⟨k, hk, rfl⟩ := List.mem_map.mp hm
      exact ⟨k, rfl, hs k hk⟩
    case tuple els ro =>
      obtain ⟨xs, hx, -⟩ := hs
      simp only []
      exact .inr (.inr (.inr (.inr (.inl ⟨_, List.mem_singleton_self _, xs, hx⟩))))
    case object ms cs ks si ni fl =>
      rcases hs with ⟨hc, hk, hf, hnn⟩ | ⟨-, -, ha⟩ | ⟨⟨o, ho, hnp⟩, _, hcall, hctor, _, _⟩
      · apply merge_accepts; left
        have hsig : (!cs.isEmpty || !ks.isEmpty) = false := by simp [hc, hk]
        have htop : nonNullishTop ms cs ks si ni fl = true := by
          simp only [nonNullishTop, OBJ_FLAG_NONNULLISH_TOP, hc, hk, List.isEmpty_nil, Bool.and_self, Bool.true_and,
            Bool.or_eq_true, bne_iff_ne, ne_eq]
          exact .inl hf
        simp only [hsig, htop, Bool.false_eq_true, ↓reduceIte]
        unfold Spec.Proper at hp
        cases hdw : decode w
        · simp [hdw] at hnn
        · simp [hdw] at hnn
        · exact flag_row (f := .bool) (by simp) (by show (decode w matches .bool _) = true; rw [hdw])
        · simp [hdw] at hp
        · simp [hdw] at hp
        · exact flag_row (f := .heap) (by simp) ⟨_, hdw⟩
        · exact flag_row (f := .num) (by simp) (by show (decode w matches .number _) = true; rw [hdw])
        · simp [hdw] at hp
      · exact merge_accepts (.inr (by simpa [objectAdmits, OBJ_ADMITS_SHIFT] using admit_accepts ag ha))
      · apply merge_accepts
        left
        split
        · rename_i hsig
          simp only [Bool.or_eq_true, Bool.not_eq_true', List.isEmpty_eq_false_iff] at hsig
          refine flag_row (f := .fn) (by simp) ?_
          rcases hsig with hc | hk
          · exact (hcall.resolve_left hc).1
          · exact (hctor.resolve_left hk).1
        · split
          · exact flag_row (f := .heap) (by simp) (obj_heap ho)
          · refine flag_row (f := .obj) (by simp) ⟨o, ho, ?_⟩
            cases o <;> simp_all
    case «class» d args =>
      obtain ⟨cls, targs, props, proj, ho, hsub, -⟩ := hs
      simp only []
      split
      · exact flag_row (f := .heap) (by simp) (obj_heap ho)
      · exact .inr (.inr (.inl ⟨d, by simp, cls, targs, props, ho, hsub⟩))
    case iface d args mask =>
      simp only [] at hr ⊢
      by_cases hbind : ctx.rtBinding d = .bytes ∨ ctx.rtBinding d = .table
      · rcases ag.managed d args mask w (by rcases hbind with h | h <;> simp [h])
          (by rcases hbind with h | h <;> simp [h]) hs with ⟨hb, ht⟩ | ⟨hb, ht⟩
        · simp only [hb]
          exact .inr (.inr (.inr (.inl ⟨TYPE_BYTES, by simp [atomsTypeIds], ht⟩)))
        · simp only [hb, ↓reduceIte, beq_iff_eq, reduceCtorEq]
          rcases ht with ht | ht | ht
          · exact .inr (.inr (.inr (.inl ⟨TYPE_MAP, by simp [atomsTypeIds], ht⟩)))
          · exact .inr (.inr (.inr (.inl ⟨TYPE_SET, by simp [atomsTypeIds], ht⟩)))
          · exact .inr (.inr (.inr (.inl ⟨TYPE_RECORD, by simp [atomsTypeIds], ht⟩)))
      simp only [not_or] at hbind
      simp only [beq_iff_eq, hbind.1, hbind.2, ↓reduceIte] at hr ⊢
      split
      · exact flag_row (f := .any) (by simp) trivial
      rename_i htok
      simp only [htok, ↓reduceIte] at hr
      cases hbody : ctx.ifaceBody d with
      | some body =>
        simp only [hbody] at hr ⊢
        rcases hs with a | ⟨b, e1, e2⟩
        · exact merge_accepts (.inl (admit_accepts ag a))
        · have hb := ag.iface d args b w e1 e2
          simp only [hbody] at hb
          exact merge_accepts (.inr (atomsAt_bodyShape ag hp hb (merge_errors hr).2))
      | none =>
        simp only [hbody] at hr ⊢
        by_cases hin : ctx.ifaceInProgram d = true
        · simp only [hin, ↓reduceIte] at hr; exact (error_row hr).elim
        · simp only [hin, Bool.false_eq_true, ↓reduceIte]
          rcases hs with a | ⟨b, e1, e2⟩
          · exact merge_accepts (.inl (admit_accepts ag a))
          · have hb := ag.iface d args b w e1 e2
            simp only [hbody] at hb
            exact merge_accepts (.inr (flag_row (f := .nonPrimitive) (by simp) hb))
    case box =>
      obtain ⟨_, ho, -⟩ := hs
      exact flag_row (f := .heap) (by simp) (obj_heap ho)
    case machine k =>
      simp only [] at hr ⊢
      split
      · rename_i hk
        simp only [Bool.or_eq_true, beq_iff_eq, MACH_I32, MACH_U32, MACH_F32] at hk
        refine flag_row (f := .num) (by simp) ?_
        rcases hk with (rfl | rfl) | rfl
        · simp only [StepEntry, Spec.Ctx.isNumber, FlagHolds] at hs ⊢; revert hs; cases decode w <;> simp
        · simp only [StepEntry, Spec.Ctx.isNumber, FlagHolds] at hs ⊢; revert hs; cases decode w <;> simp
        · simpa [StepEntry, FlagHolds] using hs
      · split
        · rename_i hk
          simp only [beq_iff_eq, MACH_I64] at hk
          subst hk
          simp only [StepEntry, ↓reduceIte, show ¬ (2 = 1) by decide] at hs
          obtain ⟨bits, hb⟩ := hs
          exact .inr (.inr (.inr (.inl ⟨TYPE_BOXED_I64, by simp [atomsTypeIds], ag.boxedI64 w bits hb⟩)))
        · rename_i h1 h2; simp only [h1, h2, ↓reduceIte, Bool.false_eq_true] at hr; exact (error_row hr).elim
    case wellknownSym => exact (error_row hr).elim
    case polyThis => exact (error_row hr).elim

/-- A check never rejects a value of its type. Every value of `t` passes the generated atoms (at the row level; tuple
and intersection atoms are expanded by the same theorem), unless the row is an error (the caller reports an ICE instead
of emitting a check), including boxed 64-bit machine scalars (`MACH_I64` / `TYPE_BOXED_I64`). -/
theorem guardAtomsOf_local_complete {ctx c tid} (ag : Agrees ctx c tid)
    {path : List Int} {t : TypeId} {w}
    (h : Denotes c t w) (hr : (guardAtomsOf ctx path t).errors = []) :
    RowAccepts c tid (guardAtomsOf ctx path t) w := by
  unfold guardAtomsOf at hr ⊢
  simp only [show ¬ ((t : Int) < 0) by omega, ↓reduceIte] at hr ⊢
  exact atomsAt_complete ag _ _ _ _ h hr

end LithFormal.EngineTypes
