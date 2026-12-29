import LithFormal.EmitTs

/-! The HIR `TypeEntry` table row (packages/compiler/src/hir/types/types.ts), one
constructor per `TY_*` tag. Constructor binder names are the TypeScript field
names; fields no decision reads are omitted. The single child walker
`typeEntryChildren` is a `ts_def` over this inductive: Lean rejects a
missing constructor branch, and tsc rejects a TypeScript tag missing here
(the generated switch has no default and must return). -/

namespace LithFormal.EngineTypes
open LithFormal.EmitTs

/-- A HIR type id; 0 is `NO_TYPE`. -/
abbrev TypeId := Nat

/-- A declaration key (`module#declPath`). -/
abbrev DefKey := String

structure TemplateSpan where
  type : TypeId
  literal : String

structure ObjectMember where
  name : String
  type : TypeId
  flags : Nat
  /-- A well-known symbol key, or 0 for a named member. -/
  sym : Nat

structure FuncTypeParam where
  paramId : TypeId
  constraint : TypeId
  defaultType : TypeId

structure FuncParam where
  type : TypeId
  optional : Bool
  rest : Bool

structure FuncSig where
  typeParams : List FuncTypeParam
  params : List FuncParam
  returnType : TypeId
  thisType : TypeId

structure IndexSig where
  valueType : TypeId
  readonly : Bool

-- Wire constants shared by the guard and subtype rules.
ts_const ADMITS_STRING : Nat := 1 from "hir/types/types.ts"
ts_const ADMITS_NUMBER : Nat := 2 from "hir/types/types.ts"
ts_const ADMITS_BOOLEAN : Nat := 4 from "hir/types/types.ts"
ts_const ADMITS_BIGINT : Nat := 8 from "hir/types/types.ts"
ts_const TUP_REQ : Nat := 1 from "hir/types/types.ts"
ts_const TUP_OPT : Nat := 2 from "hir/types/types.ts"
ts_const TUP_REST : Nat := 3 from "hir/types/types.ts"

structure TupleElem where
  kind : Nat
  type : TypeId

inductive LitValue where
  | string (value : String)
  | number (value : Float)
  | boolean (value : Bool)
  | bigint (value : String)

inductive EnumMemberValue where
  | number (name : String) (numValue : Float)
  | string (name : String) (strValue : String)

def EnumMemberValue.name : EnumMemberValue → String
  | .number name _ | .string name _ => name

/-- The two deferred operators the TIR writer writes (`T[K]` and `Awaited<T>`); the never-emitted keyof /
    mapped / conditional forms were retired with LTRE 7. -/
inductive DelayedSpec where
  | indexAccess (objectType indexType : TypeId)
  | awaited (target : TypeId)

inductive TypeEntry where
  | void | undefined | null | boolean | number | bigint | string | never | unknown | objectKw
  | wellknownSym (sym : Nat)
  | lit (lit : LitValue)
  | template (head : String) (spans : List TemplateSpan)
  | polyThis (owner : DefKey)
  | «class» («def» : DefKey) (typeArgs : List TypeId)
  | object (members : List ObjectMember) (callSignatures constructSignatures : List FuncSig)
      (stringIndex numberIndex : Option IndexSig) (flags : Nat)
  | iface («def» : DefKey) (typeArgs : List TypeId) (admits : Nat)
  | array (elem : TypeId) (readonly : Bool)
  | tuple (elements : List TupleElem) (readonly : Bool)
  | func (signatures : List FuncSig)
  | union (members : List TypeId)
  | intersection (members : List TypeId)
  | tparam (owner : DefKey) (index : Nat) (constraint defaultType : TypeId)
  | delayed (spec : DelayedSpec) (resolved : TypeId)
  | enum («def» : DefKey) (memberName : String) (members : List EnumMemberValue)
  | machine (machine : Nat)
  | box (inner : TypeId)

ts_type TypeId => "Id" from ""
ts_type DefKey => "DefKey" from "hir/ids.ts"
ts_type TemplateSpan => "TemplateSpan<Id>" from "hir/types/types.ts"
ts_type ObjectMember => "ObjectMember<Id>" from "hir/types/types.ts"
ts_type FuncTypeParam => "FuncTypeParam<Id>" from "hir/types/types.ts"
ts_type FuncParam => "FuncParam<Id>" from "hir/types/types.ts"
ts_type FuncSig => "FuncSig<Id>" from "hir/types/types.ts"
ts_type IndexSig => "IndexSig<Id>" from "hir/types/types.ts"
ts_type TupleElem => "TupleElem<Id>" from "hir/types/types.ts"
ts_tagged LitValue => "LitValue" by kind "LIT_" from "hir/types/types.ts"
ts_tagged EnumMemberValue => "EnumMemberValue" by kind "LIT_" from "hir/types/types.ts"
ts_tagged DelayedSpec => "DelayedSpec<Id>" by op "DELAYED_" from "hir/types/types.ts"
ts_tagged TypeEntry => "TypeEntry<Id>" by tag "TY_" from "hir/types/types.ts"

set_option lith.tsFile "hir/types/type-walk.gen.ts"

/-- Every type id one signature refers to: type parameters, parameters, result and declared `this`. -/
private ts_def signatureChildren (sig : FuncSig) : List TypeId :=
  sig.typeParams.flatMap (fun tp => [tp.paramId, tp.constraint, tp.defaultType]) ++
    sig.params.map (fun p => p.type) ++ [sig.returnType] ++
    (if sig.thisType == 0 then [] else [sig.thisType])

/-- Every type id a deferred type operator refers to. -/
private ts_def delayedChildren (spec : DelayedSpec) : List TypeId :=
  match spec with
  | .awaited target => [target]
  | .indexAccess objectType indexType => [objectType, indexType]

/-- The type ids one table entry refers to directly (NO_TYPE slots included, except an absent `this`). -/
ts_def typeEntryChildren (entry : TypeEntry) : List TypeId :=
  match entry with
  | .void | .undefined | .null | .boolean | .number | .bigint | .string | .never | .unknown
  | .objectKw | .wellknownSym _ | .lit _ | .polyThis _ | .enum _ _ _ | .machine _ => []
  | .template _ spans => spans.map (fun span => span.type)
  | .«class» _ typeArgs | .iface _ typeArgs _ => typeArgs
  | .object members callSignatures constructSignatures stringIndex numberIndex _ =>
    members.map (fun member => member.type) ++ callSignatures.flatMap signatureChildren ++
      constructSignatures.flatMap signatureChildren ++
      (match stringIndex with
        | some index => [index.valueType]
        | none => []) ++
      (match numberIndex with
        | some index => [index.valueType]
        | none => [])
  | .array elem _ => [elem]
  | .tuple elements _ => elements.map (fun element => element.type)
  | .func signatures => signatures.flatMap signatureChildren
  | .union members | .intersection members => members
  | .tparam _ _ constraint defaultType => [constraint, defaultType]
  | .delayed spec resolved => [resolved] ++ delayedChildren spec
  | .box inner => [inner]

/-! Completeness: the walk sees every id slot. Two id renamings that agree on the
children (and on NO_TYPE) rename the entry identically, so no slot is missed. -/

def FuncSig.mapIds (f : TypeId → TypeId) (s : FuncSig) : FuncSig :=
  { typeParams := s.typeParams.map fun tp => ⟨f tp.paramId, f tp.constraint, f tp.defaultType⟩
    params := s.params.map fun p => { p with type := f p.type }
    returnType := f s.returnType
    thisType := f s.thisType }

def DelayedSpec.mapIds (f : TypeId → TypeId) : DelayedSpec → DelayedSpec
  | .awaited t => .awaited (f t)
  | .indexAccess o i => .indexAccess (f o) (f i)

def TypeEntry.mapIds (f : TypeId → TypeId) : TypeEntry → TypeEntry
  | .template h spans => .template h (spans.map fun s => { s with type := f s.type })
  | .«class» d args => .«class» d (args.map f)
  | .object ms cs ks si ni fl =>
    .object (ms.map fun m => { m with type := f m.type }) (cs.map (·.mapIds f)) (ks.map (·.mapIds f))
      (si.map fun i => { i with valueType := f i.valueType }) (ni.map fun i => { i with valueType := f i.valueType }) fl
  | .iface d args admits => .iface d (args.map f) admits
  | .array elem ro => .array (f elem) ro
  | .tuple els ro => .tuple (els.map fun e => ⟨e.kind, f e.type⟩) ro
  | .func sigs => .func (sigs.map (·.mapIds f))
  | .union ms => .union (ms.map f)
  | .intersection ms => .intersection (ms.map f)
  | .tparam o i c d => .tparam o i (f c) (f d)
  | .delayed spec r => .delayed (spec.mapIds f) (f r)
  | .box inner => .box (f inner)
  | e => e

theorem signatureChildren_complete (s : FuncSig) (f g : TypeId → TypeId)
    (h : ∀ x ∈ signatureChildren s, f x = g x) (h0 : f 0 = g 0) : s.mapIds f = s.mapIds g := by
  cases s with
  | mk tps ps r th =>
    simp only [signatureChildren, List.mem_append, List.mem_flatMap, List.mem_map,
      List.mem_cons] at h
    simp only [FuncSig.mapIds, FuncSig.mk.injEq]
    refine ⟨List.map_congr_left fun tp m => ?_, List.map_congr_left fun p m => ?_,
      h _ (.inl (.inr (by simp))), ?_⟩
    · have := h tp.paramId (.inl (.inl (.inl ⟨tp, m, by simp⟩)))
      have := h tp.constraint (.inl (.inl (.inl ⟨tp, m, by simp⟩)))
      have := h tp.defaultType (.inl (.inl (.inl ⟨tp, m, by simp⟩)))
      simp_all
    · have := h p.type (.inl (.inl (.inr ⟨p, m, rfl⟩)))
      simp_all
    · by_cases z : th = 0
      · subst z; exact h0
      · exact h th (.inr (by simp [z]))

theorem delayedChildren_complete (s : DelayedSpec) (f g : TypeId → TypeId)
    (h : ∀ x ∈ delayedChildren s, f x = g x) : s.mapIds f = s.mapIds g := by
  cases s <;> simp_all [delayedChildren, DelayedSpec.mapIds]

private theorem sigs_complete (sigs : List FuncSig) (f g : TypeId → TypeId)
    (h : ∀ x ∈ sigs.flatMap signatureChildren, f x = g x) (h0 : f 0 = g 0) :
    sigs.map (·.mapIds f) = sigs.map (·.mapIds g) :=
  List.map_congr_left fun s m => signatureChildren_complete s f g (fun x hx =>
    h x (List.mem_flatMap.mpr ⟨s, m, hx⟩)) h0

theorem typeEntryChildren_complete (e : TypeEntry) (f g : TypeId → TypeId)
    (h : ∀ x ∈ typeEntryChildren e, f x = g x) (h0 : f 0 = g 0) :
    e.mapIds f = e.mapIds g := by
  cases e with
  | object ms cs ks si ni fl =>
    simp only [typeEntryChildren, List.mem_append] at h
    simp only [TypeEntry.mapIds, TypeEntry.object.injEq]
    refine ⟨List.map_congr_left fun m hm => ?_, sigs_complete cs f g (fun x hx => h x (by simp_all)) h0,
      sigs_complete ks f g (fun x hx => h x (by simp_all)) h0, ?_, ?_, trivial⟩
    · simp [h m.type (.inl (.inl (.inl (.inl (List.mem_map.mpr ⟨m, hm, rfl⟩)))))]
    · cases si <;> simp_all
    · cases ni <;> simp_all
  | func sigs =>
    simp only [typeEntryChildren] at h
    simp only [TypeEntry.mapIds, TypeEntry.func.injEq]
    exact sigs_complete sigs f g h h0
  | delayed spec r =>
    simp only [typeEntryChildren, List.mem_append, List.mem_singleton] at h
    simp only [TypeEntry.mapIds, TypeEntry.delayed.injEq]
    exact ⟨delayedChildren_complete spec f g fun x hx => h x (.inr hx), h r (.inl rfl)⟩
  | _ => simp_all [typeEntryChildren, TypeEntry.mapIds]

end LithFormal.EngineTypes
