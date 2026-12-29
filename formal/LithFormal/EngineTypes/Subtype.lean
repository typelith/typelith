import LithFormal.EngineTypes.TypeEntry

/-! The HIR subtype relation and the conversion classifier.

`subtypeStep` is one step of every subtype rule on resolved ids; its nested queries
go through the callback `rec`, so the Lean proofs see the same rules TypeScript
runs (`hir/types/subtype.gen.ts`). The coinductive (Amadio–Cardelli) driver that answers
`rec` — the assumption stack and a memo of closed answers within one query — is the
host's `hir/types/subtype-driver.ts`. `checker_denotes_sound` (`SubtypeSemRules.lean`) is the semantic
theorem: an accepted pair is a value-set inclusion under `Spec.Denotes`, with the trusted
rules and host facts it rests on named there; `replay_denotes_sound` (`SubtypeReplay.lean`)
applies it to replayed certificates. The template
literal span matcher (UTF-16 `indexOf` / `slice`) stays in the host,
`hir/types/template-match.ts`, as `matchTemplate`; the proofs treat it as an arbitrary
function.

Termination: helper recursions take `fuel`; the TypeScript callers pass
`SUBTYPE_FUEL`, far beyond any depth the JS stack reaches. -/

namespace LithFormal.Subtype
open LithFormal.EmitTs LithFormal.EngineTypes

inductive Variance where
  | invariant | covariant | contravariant | bivariant

ts_strings Variance => "VarianceKind" from "hir/types/template-match.ts"

inductive ConvertKind where
  | noop | widen | check
  deriving DecidableEq

ts_strings ConvertKind => "ConvertKind" from "hir/types/template-match.ts"

/-- The read-only type queries a checker runs against (`TypeContext` in TypeScript). -/
structure Ctx where
  getType : TypeId → Option TypeEntry
  projectSuperclassArgs : Option (DefKey → List TypeId → DefKey → Option (List TypeId))
  isSubclassOf : Option (DefKey → DefKey → Bool)
  getTypeParamVariance : Option (DefKey → Nat → Variance)
  expandIface : Option (DefKey → List TypeId → Option TypeId)
  expandNominalStructure : Option (DefKey → List TypeId → Option TypeId)

ts_type Ctx => "TypeContext<Id>" from "hir/types/template-match.ts"

set_option linter.unusedVariables false in
ts_host matchTemplate (ctx : Ctx) (text head : String) (spans : List TemplateSpan) : Bool
  from "hir/types/template-match.ts"
set_option linter.unusedVariables false in
ts_host primitiveAdmits (e : TypeEntry) : Nat from "hir/types/types.ts"

ts_const MEM_OPTIONAL : Nat := 1 from "hir/types/types.ts"
ts_const MEM_READONLY : Nat := 2 from "hir/types/types.ts"
ts_const MEM_METHOD : Nat := 4 from "hir/types/types.ts"
ts_const OBJ_FLAG_NONNULLISH_TOP : Nat := 1 from "hir/types/types.ts"
ts_const MACH_I32 : Nat := 1 from "hir/types/types.ts"
ts_const MACH_F32 : Nat := 3 from "hir/types/types.ts"
ts_const MACH_U32 : Nat := 5 from "hir/types/types.ts"

/-- A nested subtype query. -/
abbrev Rel := TypeId → TypeId → Bool

ts_type Rel => "(a: Id, b: Id) => boolean" from ""

set_option lith.tsFile "hir/types/subtype.gen.ts"

/-- Recursion budget of every entry point; the JS stack overflows long before it runs out. -/
ts_def SUBTYPE_FUEL : Nat := 1048576

/-- At most this many strings come out of a finite template expansion. -/
private ts_def MAX_TEMPLATE_EXPANSION : Nat := 512

/-! ## Context hooks with their defaults -/

/-- A type parameter's declared variance; invariant when the context does not know (TSS1035). -/
private ts_def variance (ctx : Ctx) (owner : DefKey) (index : Nat) : Variance :=
  match ctx.getTypeParamVariance with
  | some get => get owner index
  | none => Variance.invariant

private ts_def isSubclass (ctx : Ctx) (sub sup : DefKey) : Bool :=
  match ctx.isSubclassOf with
  | some test => test sub sup
  | none => false

/-- A class or interface as a structural object type. -/
private ts_def expandNominal (ctx : Ctx) (owner : DefKey) (typeArgs : List TypeId) : Option TypeId :=
  match ctx.expandNominalStructure with
  | some expand => expand owner typeArgs
  | none => none

/-- An interface as a structural object type (falling back to the nominal expansion). -/
private ts_def expandInterface (ctx : Ctx) (owner : DefKey) (typeArgs : List TypeId) : Option TypeId :=
  match ctx.expandIface with
  | some expand =>
    let expanded := expand owner typeArgs
    match expanded with
    | some id => some id
    | none => expandNominal ctx owner typeArgs
  | none => expandNominal ctx owner typeArgs

/-- Follows resolved deferred types (stops on a cycle). -/
ts_def unwrapDelayed (fuel : Nat) (ctx : Ctx) (seen : List TypeId) (id : TypeId) : TypeId :=
  match fuel with
  | 0 => id
  | n + 1 =>
    if seen.contains id then id
    else
      let entry := ctx.getType id
      match entry with
      | some e =>
        match e with
        | TypeEntry.delayed _ resolved =>
          if resolved == 0 then id else unwrapDelayed n ctx (id :: seen) resolved
        | _ => id
      | none => id

/-- `unwrapDelayed` from an empty seen list, with a fast path that allocates nothing for a type that is not deferred
    (F14): the seen list is only built once a `TY_DELAYED` link is followed. -/
ts_def resolvedId (ctx : Ctx) (id : TypeId) : TypeId :=
  let entry := ctx.getType id
  match entry with
  | some e =>
    match e with
    | TypeEntry.delayed _ resolved => if resolved == 0 then id else unwrapDelayed SUBTYPE_FUEL ctx [id] resolved
    | _ => id
  | none => id

/-- The table entry a type id denotes once deferred types are resolved. -/
ts_def entryOf (ctx : Ctx) (id : TypeId) : Option TypeEntry := ctx.getType (resolvedId ctx id)

/-- Whether `undefined` is a value of the type. -/
private ts_def admitsUndefined (fuel : Nat) (ctx : Ctx) (seen : List TypeId) (rawId : TypeId) : Bool :=
  match fuel with
  | 0 => false
  | n + 1 =>
    let id := resolvedId ctx rawId
    if seen.contains id then false
    else
      let entry := ctx.getType id
      match entry with
      | some e =>
        match e with
        | TypeEntry.undefined | TypeEntry.void | TypeEntry.unknown => true
        | TypeEntry.union members => members.any (fun m => admitsUndefined n ctx (id :: seen) m)
        | TypeEntry.intersection members => members.all (fun m => admitsUndefined n ctx (id :: seen) m)
        | _ => false
      | none => false

/-! ## Finite strings, literal and enum members -/

private ts_def enumStrings (members : List EnumMemberValue) : Option (List String) :=
  match members with
  | [] => some []
  | m :: rest =>
    match m with
    | EnumMemberValue.number _ _ => none
    | EnumMemberValue.string _ strValue =>
      let values := enumStrings rest
      match values with
      | some vs => some (strValue :: vs)
      | none => none

/-- Union arms, concatenated while the total stays within `MAX_TEMPLATE_EXPANSION`. -/
private ts_def expandArms (expand : TypeId → Option (List String)) (out : List String) (members : List TypeId) :
    Option (List String) :=
  match members with
  | [] => some out
  | m :: rest =>
    let sub := expand m
    match sub with
    | some xs =>
      if out.length + xs.length > MAX_TEMPLATE_EXPANSION then none else expandArms expand (out ++ xs) rest
    | none => none

/-- Template spans: every prefix times every choice of the next span. -/
private ts_def expandSpans (expand : TypeId → Option (List String)) (prefixes : List String) (spans : List TemplateSpan) :
    Option (List String) :=
  match spans with
  | [] => some prefixes
  | sp :: rest =>
    let choices := expand sp.type
    match choices with
    | some cs =>
      if prefixes.length * cs.length > MAX_TEMPLATE_EXPANSION then none
      else expandSpans expand (prefixes.flatMap (fun pre =>
        cs.map (fun ch => String.append (String.append pre ch) sp.literal))) rest
    | none => none

/-- Every string of a finite string type (literals, string enums, unions, templates over them). -/
ts_def expandFiniteStrings (fuel : Nat) (ctx : Ctx) (seen : List TypeId) (rawId : TypeId) :
    Option (List String) :=
  match fuel with
  | 0 => none
  | n + 1 =>
    let id := resolvedId ctx rawId
    if seen.contains id then none
    else
      let entry := ctx.getType id
      match entry with
      | some e =>
        match e with
        | TypeEntry.never => some []
        | TypeEntry.lit lit =>
          match lit with
          | .string value => some [value]
          | _ => none
        | TypeEntry.enum _ memberName members =>
          let active := if memberName == "" then members else members.filter (fun m => m.name == memberName)
          enumStrings active
        | TypeEntry.union members => expandArms (fun m => expandFiniteStrings n ctx (id :: seen) m) [] members
        | TypeEntry.template head spans =>
          expandSpans (fun t => expandFiniteStrings n ctx (id :: seen) t) [head] spans
        | _ => none
      | none => none

/-- Whether one string is a value of the type. -/
private ts_def stringFitsType (fuel : Nat) (ctx : Ctx) (text : String) (rawSup : TypeId) : Bool :=
  match fuel with
  | 0 => false
  | n + 1 =>
    let entry := entryOf ctx rawSup
    match entry with
    | some sup =>
      if primitiveAdmits sup &&& ADMITS_STRING != 0 then true
      else
        match sup with
        | TypeEntry.unknown | TypeEntry.string => true
        | TypeEntry.lit lit =>
          match lit with
          | .string value => value == text
          | _ => false
        | TypeEntry.template head spans => matchTemplate ctx text head spans
        | TypeEntry.union members => members.any (fun m => stringFitsType n ctx text m)
        | TypeEntry.intersection members => members.all (fun m => stringFitsType n ctx text m)
        | _ => false
    | none => false

private ts_def numberLiteralIs (e : TypeEntry) (x : Float) : Bool :=
  match e with
  | .lit lit =>
    match lit with
    | .number value => value == x
    | _ => false
  | _ => false

/-- Whether one enum member is a value of the type. -/
private ts_def enumMemberFitsType (fuel : Nat) (ctx : Ctx) (m : EnumMemberValue) (rawSup : TypeId) : Bool :=
  match fuel with
  | 0 => false
  | n + 1 =>
    let entry := entryOf ctx rawSup
    match entry with
    | some sup =>
      match sup with
      | TypeEntry.unknown => true
      | TypeEntry.union arms => arms.any (fun arm => enumMemberFitsType n ctx m arm)
      | TypeEntry.intersection arms => arms.all (fun arm => enumMemberFitsType n ctx m arm)
      | _ =>
        match m with
        | .number _ numValue =>
          sup matches TypeEntry.number || primitiveAdmits sup &&& ADMITS_NUMBER != 0 ||
            numberLiteralIs sup numValue
        | .string _ strValue => stringFitsType SUBTYPE_FUEL ctx strValue rawSup
    | none => false

/-! ## Disjoint value domains -/

/-- `refObject` is an array, tuple or class instance; `anyObject` is a structural row, which a closure, an array or a
    record may inhabit, so it only excludes the primitive domains. -/
inductive Domain where
  | undefined | null | boolean | number | bigint | string | symbol | function | refObject | anyObject
  deriving DecidableEq

ts_strings Domain

private ts_def litDomain (lit : LitValue) : Domain :=
  match lit with
  | .string _ => Domain.string
  | .number _ => Domain.number
  | .boolean _ => Domain.boolean
  | .bigint _ => Domain.bigint

/-- The runtime value domain of an entry, when it has exactly one. -/
private ts_def disjointDomain (e : TypeEntry) : Option Domain :=
  match e with
  | .void | .undefined => some Domain.undefined
  | .null => some Domain.null
  | .boolean => some Domain.boolean
  | .number => some Domain.number
  | .bigint => some Domain.bigint
  | .string | .template _ _ => some Domain.string
  | .wellknownSym _ => some Domain.symbol
  | .lit lit => some (litDomain lit)
  | .func _ => some Domain.function
  | .array _ _ | .tuple _ _ | .«class» _ _ | .polyThis _ => some Domain.refObject
  | .object members callSignatures constructSignatures stringIndex numberIndex flags =>
    -- A row that admits primitives and the member-less row (a non-nullish top) have no single domain.
    if flags &&& OBJ_FLAG_NONNULLISH_TOP != 0 || primitiveAdmits e != 0 then none
    else if !callSignatures.isEmpty then some Domain.function
    else if members.isEmpty && stringIndex.isNone && numberIndex.isNone && constructSignatures.isEmpty then none
    else some Domain.anyObject
  | _ => none

/-- Two literals of one kind share no value (NaN equals NaN, and the two zeros coincide). -/
private ts_def litsDisjoint (a b : LitValue) : Bool :=
  match a with
  | .string x =>
    match b with
    | .string y => x != y
    | _ => true
  | .number x =>
    match b with
    | .number y => !(x == y || x.isNaN && y.isNaN)
    | _ => true
  | .boolean x =>
    match b with
    | .boolean y => x != y
    | _ => true
  | .bigint x =>
    match b with
    | .bigint y => x != y
    | _ => true

/-- A domain only primitives inhabit. -/
private ts_def primitiveDomain (d : Option Domain) : Bool :=
  match d with
  | some x => x != Domain.refObject && x != Domain.function && x != Domain.anyObject
  | none => false

/-- Two domains share a value: equal, or a structural row against any object domain. -/
private ts_def domainsMeet (x y : Domain) : Bool :=
  x == y || x == Domain.anyObject && (y == Domain.refObject || y == Domain.function) ||
    y == Domain.anyObject && (x == Domain.refObject || x == Domain.function)

private ts_def domainsDisjoint (a b : TypeEntry) : Bool :=
  let domA := disjointDomain a
  let domB := disjointDomain b
  let distinct := match domA with
    | some x => (match domB with
      | some y => !domainsMeet x y
      | none => false)
    | none => false
  distinct || a matches .objectKw && primitiveDomain domB || b matches .objectKw && primitiveDomain domA

private ts_def leavesDisjoint (a b : TypeEntry) : Bool :=
  match a with
  | .lit litA =>
    match b with
    | .lit litB => litsDisjoint litA litB
    | _ => domainsDisjoint a b
  | _ => domainsDisjoint a b

/-- No value inhabits both types (conservative: false when unsure). -/
private ts_def areDefinitelyDisjoint (fuel : Nat) (ctx : Ctx) (rawA rawB : TypeId) : Bool :=
  match fuel with
  | 0 => false
  | n + 1 =>
    let entryA := entryOf ctx rawA
    let entryB := entryOf ctx rawB
    match entryA with
    | some a =>
      match entryB with
      | some b =>
        if a matches TypeEntry.never || b matches TypeEntry.never then true
        else
          match b with
          | TypeEntry.union members => members.all (fun m => areDefinitelyDisjoint n ctx rawA m)
          | _ =>
            match a with
            | TypeEntry.union members => members.all (fun m => areDefinitelyDisjoint n ctx m rawB)
            | _ => leavesDisjoint a b
      | none => false
    | none => false

/-! ## Boolean coverage -/

private ts_def coversBoolean (ctx : Ctx) (id : TypeId) : Bool :=
  let entry := entryOf ctx id
  match entry with
  | some e => (e matches TypeEntry.boolean | TypeEntry.unknown)
  | none => false

private ts_def isBooleanLiteral (ctx : Ctx) (id : TypeId) (want : Bool) : Bool :=
  let entry := entryOf ctx id
  match entry with
  | some e =>
    match e with
    | TypeEntry.lit lit =>
      match lit with
      | .boolean value => value == want
      | _ => false
    | _ => false
  | none => false

/-- `true | false | …` covers `boolean`. -/
private ts_def unionCoversFullBoolean (ctx : Ctx) (members : List TypeId) : Bool :=
  members.any (fun m => coversBoolean ctx m) ||
    members.any (fun m => isBooleanLiteral ctx m true) && members.any (fun m => isBooleanLiteral ctx m false)

private ts_def isUnknown (ctx : Ctx) (id : TypeId) : Bool :=
  let entry := entryOf ctx id
  match entry with
  | some e => (e matches TypeEntry.unknown)
  | none => false

private ts_def isVoid (ctx : Ctx) (id : TypeId) : Bool :=
  let entry := entryOf ctx id
  match entry with
  | some e => (e matches TypeEntry.void)
  | none => false

/-! ## Rules with nested queries (`rec`) -/

/-- `(sub [| undefined]) <: (sup [| undefined])` without allocating the unions. -/
private ts_def checkSubtypeWithUndef (fuel : Nat) (ctx : Ctx) (rec : Rel) (rawSub rawSup : TypeId)
    (subHasUndef supHasUndef : Bool) : Bool :=
  match fuel with
  | 0 => false
  | n + 1 =>
    if subHasUndef then
      (supHasUndef || admitsUndefined SUBTYPE_FUEL ctx [] rawSup) &&
        checkSubtypeWithUndef n ctx rec rawSub rawSup false supHasUndef
    else if !supHasUndef then rec rawSub rawSup
    else
      let subId := resolvedId ctx rawSub
      let entry := ctx.getType subId
      match entry with
      | some sub =>
        match sub with
        | TypeEntry.never | TypeEntry.undefined => true
        | TypeEntry.union members => members.all (fun m => checkSubtypeWithUndef n ctx rec m rawSup false true)
        | _ => rec subId rawSup
      | none => false

private ts_def checkTypeArgVariance (rec : Rel) (v : Variance) (subArg supArg : TypeId) : Bool :=
  match v with
  | .covariant => rec subArg supArg
  | .contravariant => rec supArg subArg
  | .bivariant => rec subArg supArg || rec supArg subArg
  | .invariant => rec subArg supArg && rec supArg subArg

/-- Type arguments pairwise under the declared variance of `owner`'s parameters, from `index` on. -/
private ts_def checkTypeArgs (ctx : Ctx) (rec : Rel) (owner : DefKey) (index : Nat) (subArgs supArgs : List TypeId) : Bool :=
  match supArgs with
  | [] => true
  | supArg :: supRest =>
    match subArgs with
    | [] => false
    | subArg :: subRest =>
      checkTypeArgVariance rec (variance ctx owner index) subArg supArg &&
        checkTypeArgs ctx rec owner (index + 1) subRest supRest

/-- `subDef(subArgs)` seen as its base class `supDef`: the base's type arguments. -/
private ts_def projectClassArgs (ctx : Ctx) (subDef : DefKey) (subArgs : List TypeId) (supDef : DefKey)
    (supArgs : List TypeId) : Option (List TypeId) :=
  match ctx.projectSuperclassArgs with
  | some project =>
    let projected := project subDef subArgs supDef
    match projected with
    | some args => some args
    | none => if subDef == supDef then some subArgs else none
  | none =>
    if subDef == supDef then some subArgs
    else if isSubclass ctx subDef supDef then (if supArgs.isEmpty then some [] else some subArgs)
    else none

private ts_def checkNominalClassSubtype (ctx : Ctx) (rec : Rel) (subDef : DefKey) (subArgs : List TypeId)
    (supDef : DefKey) (supArgs : List TypeId) : Bool :=
  let projected := projectClassArgs ctx subDef subArgs supDef supArgs
  match projected with
  | some args => args.length == supArgs.length && checkTypeArgs ctx rec supDef 0 args supArgs
  | none => false

/-- A function without `this` fits a position that passes none; `this: S` fits bare (`this = unknown`) only when `S` is `unknown` (Model M-Open). -/
private ts_def thisFitsBare (ctx : Ctx) (subThis : TypeId) : Bool :=
  subThis == 0 || isUnknown ctx subThis

/-- `this` types are contravariant; a missing one fits anywhere. -/
private ts_def checkThisTypeSubtype (ctx : Ctx) (rec : Rel) (subThis supThis : TypeId) : Bool :=
  if subThis == 0 then true
  else if supThis == 0 then thisFitsBare ctx subThis
  else rec supThis subThis

/-- A fixed parameter slot after rest tuples are spread. -/
structure ParamSlot where
  type : TypeId
  optional : Bool

ts_interface ParamSlot

/-- The fixed slots one parameter contributes (a rest tuple contributes its non-rest elements). -/
private ts_def fixedSlots (ctx : Ctx) (p : FuncParam) : List ParamSlot :=
  if !p.rest then [ParamSlot.mk p.type p.optional]
  else
    let entry := entryOf ctx p.type
    match entry with
    | some e =>
      match e with
      | TypeEntry.tuple elements _ =>
        (elements.filter (fun el => el.kind != TUP_REST)).map (fun el => ParamSlot.mk el.type (el.kind == TUP_OPT))
      | _ => []
    | none => []

/-- The element types a rest parameter may repeat (the last one counts). -/
private ts_def restCandidates (ctx : Ctx) (p : FuncParam) : List TypeId :=
  if !p.rest then []
  else
    let entry := entryOf ctx p.type
    match entry with
    | some e =>
      match e with
      | TypeEntry.array elem _ => [elem]
      | TypeEntry.tuple elements _ => (elements.filter (fun el => el.kind == TUP_REST)).map (fun el => el.type)
      | _ => [p.type]
    | none => [p.type]

private ts_def restElemOf (ctx : Ctx) (params : List FuncParam) : Option TypeId :=
  let rests := params.flatMap (fun p => restCandidates ctx p)
  rests.getLast?

/-- An argument for a parameter of type `src` fits one of type `dst`. A `void` parameter takes anything, so only `void` and `unknown`
    take what one was given. -/
private ts_def argumentFits (ctx : Ctx) (rec : Rel) (src dst : TypeId) (srcOpt dstOpt : Bool) : Bool :=
  isVoid ctx dst || isUnknown ctx dst ||
    (!isVoid ctx src && checkSubtypeWithUndef SUBTYPE_FUEL ctx rec src dst srcOpt dstOpt)

/-- One source parameter against what a caller of the target passes in that position. -/
private ts_def slotCompatible (ctx : Ctx) (rec : Rel) (supRest : Option TypeId) (subP : ParamSlot)
    (supP : Option ParamSlot) : Bool :=
  match supP with
  | some p =>
    (!p.optional || subP.optional || admitsUndefined SUBTYPE_FUEL ctx [] subP.type) &&
      argumentFits ctx rec p.type subP.type p.optional subP.optional
  | none =>
    match supRest with
    | some restElem =>
      (subP.optional || admitsUndefined SUBTYPE_FUEL ctx [] subP.type) &&
        argumentFits ctx rec restElem subP.type false subP.optional
    | none => isUnknown ctx subP.type

private ts_def fixedParamsCompatible (ctx : Ctx) (rec : Rel) (supRest : Option TypeId) (subFixed supFixed : List ParamSlot) :
    Bool :=
  match subFixed with
  | [] => true
  | subP :: subTail =>
    slotCompatible ctx rec supRest subP supFixed.head? &&
      fixedParamsCompatible ctx rec supRest subTail supFixed.tail

private ts_def typeParamCompatible (ctx : Ctx) (rec : Rel) (subTp supTp : FuncTypeParam) : Bool :=
  if subTp.paramId != supTp.paramId && subTp.paramId != 0 && supTp.paramId != 0 then false
  else if subTp.constraint == 0 then true
  else if supTp.constraint == 0 then isUnknown ctx subTp.constraint
  else subTp.paramId == supTp.paramId && rec supTp.constraint subTp.constraint

private ts_def typeParamsCompatible (ctx : Ctx) (rec : Rel) (subTps supTps : List FuncTypeParam) : Bool :=
  match supTps with
  | [] => true
  | supTp :: supRest =>
    match subTps with
    | [] => false
    | subTp :: subRest => typeParamCompatible ctx rec subTp supTp && typeParamsCompatible ctx rec subRest supRest

/-- Signatures: contravariant `this`, type parameters pairwise, covariant result (a void target drops it),
    contravariant parameters with optional and rest slots. -/
private ts_def checkFuncSigSubtype (ctx : Ctx) (rec : Rel) (subSig supSig : FuncSig) : Bool :=
  let subFixed := subSig.params.flatMap (fun p => fixedSlots ctx p)
  let supFixed := supSig.params.flatMap (fun p => fixedSlots ctx p)
  let subRest := restElemOf ctx subSig.params
  let supRest := restElemOf ctx supSig.params
  checkThisTypeSubtype ctx rec subSig.thisType supSig.thisType &&
    subSig.typeParams.length == supSig.typeParams.length &&
    typeParamsCompatible ctx rec subSig.typeParams supSig.typeParams &&
    (isVoid ctx supSig.returnType || isUnknown ctx supSig.returnType ||
      (!isVoid ctx subSig.returnType && rec subSig.returnType supSig.returnType)) &&
    fixedParamsCompatible ctx rec supRest subFixed supFixed &&
    (match subRest with
      | some subRestElem =>
        (supFixed.drop subFixed.length).all (fun p =>
          argumentFits ctx rec p.type subRestElem p.optional false) &&
          (match supRest with
            | some supRestElem => argumentFits ctx rec supRestElem subRestElem false false
            | none => isUnknown ctx subRestElem)
      | none => true)

/-- Every target signature has a source signature that fits it. -/
private ts_def signaturesCover (ctx : Ctx) (rec : Rel) (subSigs supSigs : List FuncSig) : Bool :=
  supSigs.all (fun supSig => subSigs.any (fun subSig => checkFuncSigSubtype ctx rec subSig supSig))

/-- Index signatures: a writable target is invariant, a readonly one covariant. -/
private ts_def indexCovers (rec : Rel) (sub sup : Option IndexSig) : Bool :=
  match sup with
  | some supIndex =>
    match sub with
    | some subIndex =>
      if !supIndex.readonly then
        !subIndex.readonly && rec subIndex.valueType supIndex.valueType && rec supIndex.valueType subIndex.valueType
      else rec subIndex.valueType supIndex.valueType
    | none => false
  | none => true

private ts_def memberMatches (target m : ObjectMember) : Bool :=
  if target.sym != 0 then m.sym == target.sym else m.sym == 0 && m.name == target.name

private ts_def findObjectMember (members : List ObjectMember) (target : ObjectMember) : Option ObjectMember :=
  members.find? (fun m => memberMatches target m)

/-- One target member against the source row. -/
private ts_def memberCovers (ctx : Ctx) (rec : Rel) (subMembers : List ObjectMember) (subStringIndex : Option IndexSig)
    (dst : ObjectMember) : Bool :=
  let dstOpt := dst.flags &&& MEM_OPTIONAL != 0
  let dstReadonly := dst.flags &&& (MEM_READONLY ||| MEM_METHOD) != 0
  let found := findObjectMember subMembers dst
  match found with
  | some src =>
    let srcOpt := src.flags &&& MEM_OPTIONAL != 0
    let srcReadonly := src.flags &&& (MEM_READONLY ||| MEM_METHOD) != 0
    if !dstOpt && srcOpt then false
    else if dstReadonly then checkSubtypeWithUndef SUBTYPE_FUEL ctx rec src.type dst.type srcOpt dstOpt
    else
      !srcReadonly && checkSubtypeWithUndef SUBTYPE_FUEL ctx rec src.type dst.type srcOpt dstOpt &&
        checkSubtypeWithUndef SUBTYPE_FUEL ctx rec dst.type src.type dstOpt srcOpt
  | none =>
    -- An open source row may still carry the member at run time (width subtyping), so an absent optional target
    -- member is covered only by a string index whose values fit it; without one the pair is not a subtype and the
    -- conversion keeps its check (①).
    if !dstOpt || dst.sym != 0 then false
    else
      match subStringIndex with
      | some index =>
        (dstReadonly || !index.readonly) &&
          checkSubtypeWithUndef SUBTYPE_FUEL ctx rec index.valueType dst.type false true &&
          (dstReadonly || checkSubtypeWithUndef SUBTYPE_FUEL ctx rec dst.type index.valueType true false)
      | none => false

/-- Structural objects (call and construct signatures). -/
private ts_def checkObjectSubtype (ctx : Ctx) (rec : Rel) (subMembers : List ObjectMember) (subCalls subCtors : List FuncSig)
    (subString subNumber : Option IndexSig) (supMembers : List ObjectMember) (supCalls supCtors : List FuncSig)
    (supString supNumber : Option IndexSig) : Bool :=
  signaturesCover ctx rec subCalls supCalls && signaturesCover ctx rec subCtors supCtors &&
    indexCovers rec subString supString && indexCovers rec subNumber supNumber &&
    supMembers.all (fun dst => memberCovers ctx rec subMembers subString dst)

private ts_def tupleRest (elements : List TupleElem) : Option TypeId :=
  let last := elements.getLast?
  match last with
  | some el => if el.kind == TUP_REST then some el.type else none
  | none => none

private ts_def tupleFixed (elements : List TupleElem) : List TupleElem :=
  if (tupleRest elements).isSome then elements.dropLast else elements

/-- Writable tuples: the same slots, each invariant. -/
private ts_def tupleSlotsInvariant (rec : Rel) (subElems supElems : List TupleElem) : Bool :=
  match supElems with
  | [] => true
  | te :: supTail =>
    match subElems with
    | [] => false
    | se :: subTail =>
      se.kind == te.kind && rec se.type te.type && rec te.type se.type && tupleSlotsInvariant rec subTail supTail

/-- One fixed slot of a readonly target tuple. -/
private ts_def readonlySlotCovers (ctx : Ctx) (rec : Rel) (subRest : Option TypeId) (se : Option TupleElem) (te : TupleElem) :
    Bool :=
  let tOpt := te.kind == TUP_OPT
  match se with
  | some s =>
    (s.kind != TUP_OPT || tOpt) && checkSubtypeWithUndef SUBTYPE_FUEL ctx rec s.type te.type (s.kind == TUP_OPT) tOpt
  | none =>
    match subRest with
    | some restElem => tOpt && checkSubtypeWithUndef SUBTYPE_FUEL ctx rec restElem te.type false true
    | none => tOpt

private ts_def tupleFixedCovers (ctx : Ctx) (rec : Rel) (subRest : Option TypeId) (subFixed supFixed : List TupleElem) :
    Bool :=
  match supFixed with
  | [] => true
  | te :: supTail =>
    readonlySlotCovers ctx rec subRest subFixed.head? te && tupleFixedCovers ctx rec subRest subFixed.tail supTail

private ts_def checkTupleSubtype (ctx : Ctx) (rec : Rel) (subElems : List TupleElem) (subReadonly : Bool)
    (supElems : List TupleElem) (supReadonly : Bool) : Bool :=
  if !supReadonly then
    !subReadonly && subElems.length == supElems.length && tupleSlotsInvariant rec subElems supElems
  else
    let supRest := tupleRest supElems
    let subRest := tupleRest subElems
    let supFixed := tupleFixed supElems
    let subFixed := tupleFixed subElems
    (supRest.isSome || subRest.isNone && subFixed.length ≤ supFixed.length) &&
      tupleFixedCovers ctx rec subRest subFixed supFixed &&
      (match supRest with
        | some restTarget =>
          (subFixed.drop supFixed.length).all (fun se =>
            checkSubtypeWithUndef SUBTYPE_FUEL ctx rec se.type restTarget (se.kind == TUP_OPT) false) &&
            (match subRest with
              | some restElem => rec restElem restTarget
              | none => true)
        | none => true)

private ts_def smallUnionArms (ctx : Ctx) (id : TypeId) : Option (List TypeId) :=
  let entry := entryOf ctx id
  match entry with
  | some e =>
    match e with
    | TypeEntry.union arms => if arms.length ≤ 32 then some arms else none
    | _ => none
  | none => none

/-- For `(A1 | A2) & B`, an arm disjoint from another factor drops out; every
    remaining arm must fit. The first small union factor is distributed. -/
private ts_def distributeIntersection (ctx : Ctx) (rec : Rel) (before rest : List TypeId) (supId : TypeId) : Bool :=
  match rest with
  | [] => false
  | m :: after =>
    let arms := smallUnionArms ctx m
    match arms with
    | some unionArms =>
      unionArms.all (fun arm =>
        (before ++ after).any (fun other => areDefinitelyDisjoint SUBTYPE_FUEL ctx arm other) || rec arm supId)
    | none => distributeIntersection ctx rec (before ++ [m]) after supId

/-! ## The rules, in order

Each stage decides what it can and hands the rest to the next one. -/

/-- Literal sources: their base type, the same literal, or a template pattern. -/
private ts_def checkLiteral (ctx : Ctx) (lit : LitValue) (sup : TypeEntry) : Bool :=
  match lit with
  | .string value =>
    match sup with
    | .string => true
    | .lit supLit =>
      match supLit with
      | .string supValue => value == supValue
      | _ => false
    | .template head spans => matchTemplate ctx value head spans
    | _ => false
  | .number value =>
    match sup with
    | .number => true
    | .lit supLit =>
      match supLit with
      | .number supValue => value == supValue || value.isNaN && supValue.isNaN
      | _ => false
    | _ => false
  | .boolean value =>
    match sup with
    | .boolean => true
    | .lit supLit =>
      match supLit with
      | .boolean supValue => value == supValue
      | _ => false
    | _ => false
  | .bigint value =>
    match sup with
    | .bigint => true
    | .lit supLit =>
      match supLit with
      | .bigint supValue => value == supValue
      | _ => false
    | _ => false

/-- Polymorphic `this` of `owner`. -/
private ts_def checkPolyThis (ctx : Ctx) (rec : Rel) (owner : DefKey) (supId : TypeId) (sup : TypeEntry) : Bool :=
  match sup with
  | .polyThis supOwner => owner == supOwner || isSubclass ctx owner supOwner
  | .«class» supDef supArgs =>
    if !supArgs.isEmpty then false
    else if owner == supDef then true
    else
      match ctx.projectSuperclassArgs with
      | some project => (project owner [] supDef).isSome
      | none => isSubclass ctx owner supDef
  | .iface _ _ _ | .object _ _ _ _ _ _ =>
    let expanded := expandNominal ctx owner []
    match expanded with
    | some exp => rec exp supId
    | none => false
  | _ => false

/-- `object` holds every non-primitive (the `{}` top excepted). -/
private ts_def objectKeywordAdmits (sub : TypeEntry) : Bool :=
  match sub with
  | .«class» _ _ | .polyThis _ | .array _ _ | .tuple _ _ | .func _ | .box _ => true
  | .iface _ _ admits => admits == 0
  | .object _ calls ctors _ _ flags =>
    !calls.isEmpty || !ctors.isEmpty || (flags &&& OBJ_FLAG_NONNULLISH_TOP == 0 && primitiveAdmits sub == 0)
  | _ => false

/-- The `{}` top admits everything but the nullish types and unresolved parameters. -/
private ts_def nonNullishTopAdmits (sub : TypeEntry) : Bool :=
  !(sub matches .null | .undefined | .void | .unknown | .tparam _ _ _ _ | .delayed _ _)

/-- A primitive the target's admission mask lets in. -/
private ts_def admittedPrimitive (sub : TypeEntry) (admits : Nat) : Bool :=
  match sub with
  | .string | .template _ _ => admits &&& ADMITS_STRING != 0
  | .number => admits &&& ADMITS_NUMBER != 0
  | .machine machine => (machine == MACH_I32 || machine == MACH_U32 || machine == MACH_F32) && admits &&& ADMITS_NUMBER != 0
  | .boolean => admits &&& ADMITS_BOOLEAN != 0
  | .bigint => admits &&& ADMITS_BIGINT != 0
  | .lit lit =>
    match lit with
    | .string _ => admits &&& ADMITS_STRING != 0
    | .number _ => admits &&& ADMITS_NUMBER != 0
    | .boolean _ => admits &&& ADMITS_BOOLEAN != 0
    | .bigint _ => admits &&& ADMITS_BIGINT != 0
  | _ => false

private ts_def sameTypeParam (owner : DefKey) (index : Nat) (constraint : TypeId) (sup : TypeEntry) : Bool :=
  match sup with
  | .tparam supOwner supIndex supConstraint _ =>
    owner == supOwner && index == supIndex && (supConstraint == 0 || constraint == supConstraint)
  | _ => false

/-- Rule 17 on: rows, callables, arrays and tuples. -/
private ts_def checkRows (ctx : Ctx) (rec : Rel) (sub sup : TypeEntry) : Bool :=
  match sub with
  | .object members calls ctors stringIndex numberIndex flags =>
    match sup with
    | .object supMembers supCalls supCtors supString supNumber _ =>
      (!calls.isEmpty || !ctors.isEmpty ||
        (flags &&& OBJ_FLAG_NONNULLISH_TOP == 0 && (primitiveAdmits sub &&& primitiveAdmits sup == primitiveAdmits sub))) &&
        checkObjectSubtype ctx rec members calls ctors stringIndex numberIndex supMembers supCalls supCtors supString
          supNumber
    | .func signatures =>
      !calls.isEmpty && signaturesCover ctx rec calls signatures
    | _ => false
  | .func signatures =>
    match sup with
    | .object supMembers supCalls supCtors supString supNumber _ =>
      !supCalls.isEmpty && supCtors.isEmpty && supString.isNone &&
        supNumber.isNone && supMembers.isEmpty && signaturesCover ctx rec signatures supCalls
    | .func supSignatures =>
      signaturesCover ctx rec signatures supSignatures
    | _ => false
  | .array elem readonly =>
    match sup with
    | .array supElem supReadonly => (!readonly || supReadonly) && rec elem supElem
    | _ => false
  | .tuple elements readonly =>
    match sup with
    | .array supElem supReadonly =>
      (!readonly || supReadonly) && elements.all (fun el =>
        checkSubtypeWithUndef SUBTYPE_FUEL ctx rec el.type supElem (el.kind == TUP_OPT) false)
    | .tuple supElements supReadonly => checkTupleSubtype ctx rec elements readonly supElements supReadonly
    | _ => false
  | _ => false

/-- Rule 16 (target side): an interface target as its structural expansion. -/
private ts_def checkExpandedTarget (ctx : Ctx) (rec : Rel) (subId : TypeId) (sub : TypeEntry) (supId : TypeId)
    (sup : TypeEntry) : Bool :=
  match sup with
  | .iface supDef supArgs _ =>
    let expanded := expandInterface ctx supDef supArgs
    match expanded with
    | some exp => if exp != supId then rec subId exp else checkRows ctx rec sub sup
    | none => checkRows ctx rec sub sup
  | _ => checkRows ctx rec sub sup

private ts_def sameInterfaceArgs (ctx : Ctx) (rec : Rel) (subDef : DefKey) (subArgs : List TypeId) (subAdmits : Nat)
    (sup : TypeEntry) : Bool :=
  match sup with
  | .iface supDef supArgs supAdmits =>
    subDef == supDef && (subAdmits &&& supAdmits == subAdmits) &&
      subArgs.length == supArgs.length && checkTypeArgs ctx rec supDef 0 subArgs supArgs
  | _ => false

/-- Rule 16 (source side): an interface source as its structural expansion. The target admits every primitive the interface
    admits: the expansion of `Sized<number>` keeps the mask of the declaration and does not say that a string is one. -/
private ts_def checkExpandedSource (ctx : Ctx) (rec : Rel) (subDef : DefKey) (subArgs : List TypeId) (subAdmits : Nat)
    (subId : TypeId) (sub : TypeEntry) (supId : TypeId) (sup : TypeEntry) : Bool :=
  let expanded := expandInterface ctx subDef subArgs
  match expanded with
  | some exp =>
    if exp != subId then (subAdmits &&& primitiveAdmits sup == subAdmits) && rec exp supId
    else checkExpandedTarget ctx rec subId sub supId sup
  | none => checkExpandedTarget ctx rec subId sub supId sup

/-- Rule 16: the same interface by its type arguments, otherwise interfaces by their expansion
    (expanded only when needed: an expansion may intern a type). -/
private ts_def checkInterfaces (ctx : Ctx) (rec : Rel) (subId : TypeId) (sub : TypeEntry) (supId : TypeId)
    (sup : TypeEntry) : Bool :=
  match sub with
  | .iface subDef subArgs subAdmits =>
    sameInterfaceArgs ctx rec subDef subArgs subAdmits sup ||
      checkExpandedSource ctx rec subDef subArgs subAdmits subId sub supId sup
  | _ => checkExpandedTarget ctx rec subId sub supId sup

/-- Rules 11–15: equal leaf tags, the i32 / f32 brand, `undefined` into `void`, the `object`
    keyword, literals, enums, polymorphic `this` and nominal classes. -/
private ts_def checkLeaves (ctx : Ctx) (rec : Rel) (subId : TypeId) (sub : TypeEntry) (supId : TypeId) (sup : TypeEntry) :
    Bool :=
  if sup matches .objectKw then sub matches .objectKw || objectKeywordAdmits sub
  else
    match sub with
    | .void => sup matches .void || checkInterfaces ctx rec subId sub supId sup
    | .undefined => sup matches .undefined | .void || checkInterfaces ctx rec subId sub supId sup
    | .null => sup matches .null || checkInterfaces ctx rec subId sub supId sup
    | .boolean => sup matches .boolean || checkInterfaces ctx rec subId sub supId sup
    | .number => sup matches .number || checkInterfaces ctx rec subId sub supId sup
    | .bigint => sup matches .bigint || checkInterfaces ctx rec subId sub supId sup
    | .string => sup matches .string || checkInterfaces ctx rec subId sub supId sup
    | .wellknownSym sym =>
      match sup with
      | .wellknownSym supSym => sym == supSym
      | _ => checkInterfaces ctx rec subId sub supId sup
    | .machine machine =>
      match sup with
      | .machine supMachine => machine == supMachine
      | .number => machine == MACH_I32 || machine == MACH_U32 || machine == MACH_F32
      | _ => checkInterfaces ctx rec subId sub supId sup
    | .box inner =>
      match sup with
      | .box supInner => rec inner supInner && rec supInner inner
      | _ => checkInterfaces ctx rec subId sub supId sup
    | .lit lit => checkLiteral ctx lit sup
    | .enum subDef memberName _ =>
      match sup with
      | .enum supDef supMember _ => subDef == supDef && (supMember == "" || memberName == supMember)
      | _ => checkInterfaces ctx rec subId sub supId sup
    | .polyThis owner => checkPolyThis ctx rec owner supId sup
    | .«class» subDef subArgs =>
      match sup with
      | .«class» supDef supArgs => checkNominalClassSubtype ctx rec subDef subArgs supDef supArgs
      | .iface _ _ _ | .object _ _ _ _ _ _ =>
        let expanded := expandNominal ctx subDef subArgs
        match expanded with
        | some exp => rec exp supId
        | none => false
      | _ => checkInterfaces ctx rec subId sub supId sup
    | _ => checkInterfaces ctx rec subId sub supId sup

/-- Rules 8–10: left intersections (with the distribution), right unions
    (`boolean` against `true | false`), and the `{}` top. -/
private ts_def checkComposite (ctx : Ctx) (rec : Rel) (subId : TypeId) (sub : TypeEntry) (supId : TypeId)
    (sup : TypeEntry) : Bool :=
  match sub with
  | .intersection members =>
    members.any (fun m => rec m supId) || distributeIntersection ctx rec [] members supId
  | _ =>
    match sup with
    | .union members =>
      sub matches .boolean && unionCoversFullBoolean ctx members || members.any (fun m => rec subId m)
    | .object _ _ _ _ _ flags =>
      if flags &&& OBJ_FLAG_NONNULLISH_TOP != 0 then nonNullishTopAdmits sub
      else checkLeaves ctx rec subId sub supId sup
    | _ => checkLeaves ctx rec subId sub supId sup

/-- Admission masks, finite template expansion (6) and whole enums (7). -/
private ts_def checkFinite (ctx : Ctx) (rec : Rel) (subId : TypeId) (sub : TypeEntry) (supId : TypeId) (sup : TypeEntry) :
    Bool :=
  if admittedPrimitive sub (primitiveAdmits sup) then true
  else
    match sub with
    | .template _ _ =>
      if sup matches .string then true
      else
        let expanded := expandFiniteStrings SUBTYPE_FUEL ctx [] subId
        match expanded with
        | some texts => texts.all (fun text => stringFitsType SUBTYPE_FUEL ctx text supId)
        | none => checkComposite ctx rec subId sub supId sup
    | .enum _ memberName members =>
      let active := if memberName == "" then members else members.filter (fun m => m.name == memberName)
      if !(sup matches .enum _ _ _) && !active.isEmpty &&
          active.all (fun m => enumMemberFitsType SUBTYPE_FUEL ctx m supId) then true
      else checkComposite ctx rec subId sub supId sup
    | _ => checkComposite ctx rec subId sub supId sup

/-- Rules 1–5: bottom and top, left unions, right intersections, type parameters. -/
private ts_def checkSubtypeBody (ctx : Ctx) (rec : Rel) (subId : TypeId) (sub : TypeEntry) (supId : TypeId)
    (sup : TypeEntry) : Bool :=
  if sub matches .never || sup matches .unknown then true
  else
    match sub with
    | .union members => members.all (fun m => rec m supId)
    | _ =>
      match sup with
      | .intersection members => members.all (fun m => rec subId m)
      | _ =>
        match sub with
        | .tparam owner index constraint _ =>
          if sameTypeParam owner index constraint sup then true
          else if constraint != 0 then rec constraint supId
          else checkFinite ctx rec subId sub supId sup
        | _ => checkFinite ctx rec subId sub supId sup

/-- One unfolding of the subtype rules on resolved ids; `rec` answers the nested queries. -/
ts_def subtypeStep (ctx : Ctx) (rec : Rel) (subId supId : TypeId) : Bool :=
  if subId == supId then true
  else
    let subEntry := ctx.getType subId
    match subEntry with
    | some sub =>
      let supEntry := ctx.getType supId
      match supEntry with
      | some sup => checkSubtypeBody ctx rec subId sub supId sup
      | none => false
    | none => false

/-- The conversion a value needs from `fromId` to `toId` (t3-normalize HK_CONVERT, tv-verify-tir), given
    the subtype checker: `noop` for equivalent types, `widen` for a proper subtype, `check` for anything
    that needs a runtime check. -/
ts_def classifyConvertWith (ctx : Ctx) (isSub : Rel) (fromId toId : TypeId) : ConvertKind :=
  if resolvedId ctx fromId == resolvedId ctx toId then ConvertKind.noop
  else if !isSub fromId toId then ConvertKind.check
  else if isSub toId fromId then ConvertKind.noop
  else ConvertKind.widen

/-- Tape kind for one resolved reader target. Arrays and tuples share a token. -/
ts_def unionKind (arm : TypeEntry) : Option String :=
  match arm with
  | .array _ _ | .tuple _ _ => some "array"
  | .object _ _ _ _ _ _ => some "object"
  | .undefined => some "undefined"
  | .null => some "null"
  | .number => some "number"
  | .string => some "string"
  | .boolean => some "boolean"
  | .lit v =>
    match v with
    | .number _ => some "number"
    | .string _ => some "string"
    | .boolean _ => some "boolean"
    | .bigint _ => none
  | _ => none

private ts_def jsonLiteral (arm : TypeEntry) : Option LitValue :=
  match arm with
  | .lit v => if v matches LitValue.bigint _ then none else some v
  | _ => none

ts_def unionLiteral (entry : TypeId → Option TypeEntry) (key : Option String) (arm : TypeEntry) :
    Option LitValue :=
  match key with
  | none => jsonLiteral arm
  | some name =>
    match arm with
    | .object members _ _ _ _ _ =>
      let field := members.find? (fun m => m.name == name && m.sym == 0)
      match field with
      | none => none
      | some m =>
        if m.flags &&& MEM_OPTIONAL == 0 then
          let target := entry m.type
          match target with
          | some e => jsonLiteral e
          | none => none
        else none
    | _ => none

private ts_def literalApart (left right : Option LitValue) : Bool :=
  match left with
  | none => false
  | some x =>
    match right with
    | none => false
    | some y => litsDisjoint x y

private ts_def differentKind (left right : Option String) : Bool :=
  match left with
  | none => right.isSome
  | some x =>
    match right with
    | none => true
    | some y => x != y

/-- Check one-step Tape dispatch, or refine a group by literal value
    (the value itself without a key, a required object field with a key). -/
ts_def checkUnionDisjoint (entry : TypeId → Option TypeEntry) (arms : List TypeEntry)
    (byValue : Bool) (key : Option String) : Bool :=
  match arms with
  | [] => true
  | a :: rest =>
    if byValue then
      let x := unionLiteral entry key a
      x.isSome && rest.all (fun b => literalApart x (unionLiteral entry key b)) &&
        checkUnionDisjoint entry rest byValue key
    else
      let k := unionKind a
      k.isSome && rest.all (fun b => differentKind k (unionKind b)) &&
        checkUnionDisjoint entry rest byValue key

end LithFormal.Subtype
