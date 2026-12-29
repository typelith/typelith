import LithFormal.AbiSpec
import LithFormal.EngineTypes.TypeEntry

/-! # Physical value semantics (read-only specification)

The ground truth every Engine-Types / Engine-MirCert safety theorem is measured against: what a 64-bit runtime `Value` word *is*
(the NaN-boxed encoding of `crates/lith-abi/src/types.rs`, constants from `AbiSpec.lean`) and when it *inhabits* a HIR type
(`Denotes`). Nothing here mentions a checker, a rule table or an emitter: an algorithm that gets a rule wrong cannot make
this file agree with it. Execution lanes must not edit it (it is protected by `check-detour-diff`); only a user ruling
changes the semantics of values.

`Denotes` is step-indexed (`Denotes c t w := ∀ k, DenotesK k c t w`), where each observation step `k + 1` is the greatest
fixed point over non-constructor connectives (`.union`, `.intersection`, `.iface`, `.tparam`, `.delayed`) with
value constructors (`.object`, `.array`, `.tuple`, `.func`, `.class`, `.box`) referring to `DenotesK j` (`j ≤ k`). This supports
both cyclic types over cyclic heaps and contravariant function / constructor signatures and generic class variance without
positivity restrictions or vacuity. -/

namespace LithFormal.Spec
open LithFormal.Abi LithFormal.EngineTypes

/-- A runtime value word. -/
abbrev Word := BitVec 64

/-- What a word encodes. `bad` is every unused pattern (specials 6..4095 are reserved). -/
inductive Kind where
  | null | undefined | bool (b : Bool) | exception | hole
  | heap (ref : Word)
  | number (n : Float)
  | bad

/-- The encoding: specials below 4096, heap addresses below 2^49, IEEE-754 doubles offset by `DOUBLE_OFFSET`. -/
def decode (w : Word) : Kind :=
  if w = VAL_NULL then .null
  else if w = VAL_UNDEFINED then .undefined
  else if w = VAL_FALSE then .bool false
  else if w = VAL_TRUE then .bool true
  else if w = VAL_EXCEPTION then .exception
  else if w = VAL_HOLE then .hole
  else if HEAP_REF_MIN ≤ w ∧ w < DOUBLE_OFFSET then .heap w
  else if DOUBLE_OFFSET ≤ w then .number (Float.ofBits (UInt64.ofNat (w - DOUBLE_OFFSET).toNat))
  else .bad

/-- Declared variance of a nominal class or interface type parameter. -/
inductive Var where
  | invariant | covariant | contravariant | bivariant
  deriving DecidableEq

/-- What lives behind a heap reference (the observable object model). -/
inductive Obj where
  | str (text : String)
  | big (n : Int)
  /-- A 64-bit machine scalar (`i64`) or opaque runtime token (`TYPE_BOXED_I64`). -/
  | i64Box (bits : UInt64)
  /-- A captured mutable binding. The reference and the stored word are distinct observations. -/
  | cell (value : Word)
  /-- Array elements; `none` is a hole. -/
  | array (elems : List (Option Word))
  /-- A closure object and its own static data properties (callable `.object`). -/
  | closure (props : List (String × Word))
  /-- A class instance or object literal (`cls = ""` for a literal), its nominal instantiation type arguments,
      and its data properties. -/
  | record (cls : DefKey) (typeArgs : List TypeId) (props : List (String × Word))

/-- The read-only world a type is interpreted in. -/
structure Ctx where
  types : TypeId → Option TypeEntry
  heap : Word → Option Obj
  isSubclassOf : DefKey → DefKey → Bool
  /-- Nominal superclass type-argument projection (`Sub<args>` viewed at base class `sup`). -/
  projectArgs : DefKey → List TypeId → DefKey → Option (List TypeId)
  /-- Declared variance of nominal class/interface type parameter `(owner, index)`. -/
  variance : DefKey → Nat → Var
  expandIface : DefKey → List TypeId → Option TypeId
  /-- Host primitive-admission mask test (`ts_host primitiveAdmits`). -/
  admits : Nat → Word → Prop
  /-- Host template-literal matcher (`ts_host matchTemplate`). -/
  template : String → String → List TemplateSpan → Prop
  /-- Well-known symbol property lookup on a heap object (`sym ≠ 0`). -/
  symProp : Word → Nat → Option Word
  /-- Closure behavioral extensionality: invoking `w` with `this = th` and argument list `args` may return `res`. -/
  calls : Word → Word → List Word → Word → Prop
  /-- Constructor behavioral extensionality: `new w(...args)` may return `res`. -/
  constructs : Word → List Word → Word → Prop

/-- Words a program may hold: neither the pending-exception marker, the array hole, nor a reserved pattern. -/
def Proper (w : Word) : Prop := match decode w with | .exception | .hole | .bad => False | _ => True

def Ctx.obj (c : Ctx) (w : Word) : Option Obj := match decode w with | .heap r => c.heap r | _ => none

def Ctx.text (c : Ctx) (w : Word) (s : String) : Prop := c.obj w = some (.str s)

def Ctx.isNumber (_c : Ctx) (w : Word) (p : Float → Prop) : Prop := match decode w with | .number n => p n | _ => False

/-- Own string-keyed data properties of a record or closure. -/
def Ctx.ownProps (c : Ctx) (w : Word) : List (String × Word) :=
  match c.obj w with
  | some (.record _ _ ps) | some (.closure ps) => ps
  | _ => []

/-- Own data property `name` of a record or closure (`none`: absent). -/
def Ctx.prop (c : Ctx) (w : Word) (name : String) : Option Word :=
  ((c.ownProps w).find? (·.1 == name)).map (·.2)

/-- Property lookup for an `ObjectMember`: named (`sym = 0`) or well-known symbol (`sym ≠ 0`). -/
def Ctx.memberProp (c : Ctx) (w : Word) (m : ObjectMember) : Option Word :=
  if m.sym = 0 then c.prop w m.name else c.symProp w m.sym

/-- `t` resolves through zero or more non-zero `.delayed` links to entry `e`. -/
inductive ResolvesTo (c : Ctx) : TypeId → TypeEntry → Prop
  | direct {t e} : c.types t = some e → (∀ s r, e = .delayed s r → r = 0) → ResolvesTo c t e
  | step {t s r e} : c.types t = some (.delayed s r) → r ≠ 0 → ResolvesTo c r e → ResolvesTo c t e

/-- A tuple slot list matched against array elements: `kind` is `TUP_REQ = 1`, `TUP_OPT = 2`, `TUP_REST = 3` (the last slot)
    of `hir/types/types.ts`. An optional slot (`kind = 2`) may be omitted at the end or present holding `undefined`. -/
def Slots (R : TypeId → Word → Prop) : List TupleElem → List (Option Word) → Prop
  | [], xs => xs = []
  | e :: es, xs =>
    if e.kind = 3 then ∀ x ∈ xs, ∃ v, x = some v ∧ R e.type v
    else match xs with
      | [] => e.kind = 2 ∧ ∀ f ∈ es, f.kind = 2 ∨ f.kind = 3
      | x :: xs =>
        (∃ v, x = some v ∧ (R e.type v ∨ (e.kind = 2 ∧ (decode v matches .undefined)))) ∧
        Slots R es xs

/-- Fixed parameter slots contributed by one `FuncParam` (spreading rest tuples `TUP_REQ = 1 / TUP_OPT = 2`). -/
def ParamFixed (c : Ctx) (p : FuncParam) (slots : List (TypeId × Bool)) : Prop :=
  if p.rest = false then slots = [(p.type, p.optional)]
  else
    (∃ elems ro, ResolvesTo c p.type (.tuple elems ro) ∧
      slots = (elems.filter (fun el => el.kind != 3)).map (fun el => (el.type, el.kind == 2))) ∨
    ((∀ elems ro, ¬ ResolvesTo c p.type (.tuple elems ro)) ∧ slots = [])

/-- Rest element types contributed by one `FuncParam` (`array`, `tuple` `TUP_REST = 3`, or fallback). -/
def ParamRest (c : Ctx) (p : FuncParam) (rests : List TypeId) : Prop :=
  if p.rest = false then rests = []
  else
    (∃ elem ro, ResolvesTo c p.type (.array elem ro) ∧ rests = [elem]) ∨
    (∃ elems ro, ResolvesTo c p.type (.tuple elems ro) ∧
      rests = (elems.filter (fun el => el.kind == 3)).map (fun el => el.type)) ∨
    ((∀ elem ro, ¬ ResolvesTo c p.type (.array elem ro)) ∧
     (∀ elems ro, ¬ ResolvesTo c p.type (.tuple elems ro)) ∧ rests = [p.type])

/-- Flattening a `List FuncParam` into its fixed slots and trailing rest element type. -/
inductive ParamsExpand (c : Ctx) : List FuncParam → List (TypeId × Bool) → List TypeId → Prop
  | nil : ParamsExpand c [] [] []
  | cons {p ps f fs r rs} : ParamFixed c p f → ParamRest c p r → ParamsExpand c ps fs rs →
      ParamsExpand c (p :: ps) (f ++ fs) (r ++ rs)

/-- A single parameter slot `(ty, optional)` accepting a proper word `w`. -/
def ParamSlotFits (D : TypeId → Word → Prop) (slot : TypeId × Bool) (w : Word) : Prop :=
  Proper w ∧ (D slot.1 w ∨ (slot.2 = true ∧ (decode w matches .undefined)))

/-- Under Model M-Open, argument list `args` fits `(fixed, rest)`: every argument is proper, every fixed slot `i`
    matches `args[i]` (or `VAL_UNDEFINED` when omitted), and every trailing argument past `fixed` matches `rest`
    (or is an arbitrary `Proper` word when `rest = none`). -/
def ArgsMatch (D : TypeId → Word → Prop) (fixed : List (TypeId × Bool)) (rest : Option TypeId)
    (args : List Word) : Prop :=
  (∀ a ∈ args, Proper a) ∧
  (∀ i (hi : i < fixed.length), ParamSlotFits D fixed[i] (args.getD i VAL_UNDEFINED)) ∧
  (∀ r, rest = some r → ∀ i (hi : i < args.length), fixed.length ≤ i → D r args[i])

/-- What an argument for a parameter of type `t` may be. A plain `void` parameter says that nobody wants the value, as a `void`
    return does: it takes any word. `void` in a union is `undefined`. -/
def Argument (c : Ctx) (D : TypeId → Word → Prop) (t : TypeId) (w : Word) : Prop :=
  ResolvesTo c t .void ∨ D t w

/-- `args` fits `params` under `c` and `D`. -/
def ArgsFit (c : Ctx) (D : TypeId → Word → Prop) (params : List FuncParam) (args : List Word) : Prop :=
  ∃ fixed rests, ParamsExpand c params fixed rests ∧ ArgsMatch (Argument c D) fixed rests.getLast? args

/-- `this` word `th` fits `thisTy` (`thisTy = 0` accepts any proper `this`). -/
def ThisFits (D : TypeId → Word → Prop) (thisTy : TypeId) (th : Word) : Prop :=
  Proper th ∧ (thisTy = 0 ∨ D thisTy th)

/-- Return word `res` fits `retTy` (a `void` return drops the return value, accepting any `Proper` word). -/
def ReturnFits (c : Ctx) (D : TypeId → Word → Prop) (retTy : TypeId) (res : Word) : Prop :=
  Proper res ∧ (ResolvesTo c retTy .void ∨ D retTy res)

/-- Generic signature type-parameter constraints hold in `D`. -/
def TypeParamsFit (D : TypeId → Word → Prop) (tps : List FuncTypeParam) : Prop :=
  ∀ tp ∈ tps, tp.constraint ≠ 0 → ∀ v, D tp.paramId v → D tp.constraint v

/-- Closure `w` satisfies call signature `sig` at observation level `D`. -/
def CallSigHolds (c : Ctx) (D : TypeId → Word → Prop) (w : Word) (sig : FuncSig) : Prop :=
  TypeParamsFit D sig.typeParams →
  ∀ th args res, c.calls w th args res → ThisFits D sig.thisType th → ArgsFit c D sig.params args →
    ReturnFits c D sig.returnType res

/-- Constructor closure `w` satisfies construct signature `sig` at observation level `D`. -/
def CtorSigHolds (c : Ctx) (D : TypeId → Word → Prop) (w : Word) (sig : FuncSig) : Prop :=
  TypeParamsFit D sig.typeParams →
  ∀ args res, c.constructs w args res → ArgsFit c D sig.params args → ReturnFits c D sig.returnType res

/-- Value-set inclusion for one nominal type argument under its declared variance. -/
def ArgFits (D : TypeId → Word → Prop) (v : Var) (instArg specArg : TypeId) : Prop :=
  match v with
  | .covariant => ∀ u, D instArg u → D specArg u
  | .contravariant => ∀ u, D specArg u → D instArg u
  | .bivariant => True
  | .invariant => ∀ u, D instArg u ↔ D specArg u

/-- Pairwise nominal type-argument check from parameter index `idx` on. -/
def ArgsVarianceFit (D : TypeId → Word → Prop) (varOf : Nat → Var) : Nat → List TypeId → List TypeId → Prop
  | _, [], [] => True
  | idx, a :: as, b :: bs => ArgFits D (varOf idx) a b ∧ ArgsVarianceFit D varOf (idx + 1) as bs
  | _, _, _ => False

/-- One unfolding of a type at word `w`: `prev` interprets value-constructor children (`j ≤ k`, supporting
    contravariance cleanly) and `R` interprets non-constructor connectives positively at the same step. -/
def StepEntry (c : Ctx) {k : Nat} (prev : (j : Nat) → j ≤ k → TypeId → Word → Prop)
    (R : TypeId → Word → Prop) (w : Word) : TypeEntry → Prop
  | .void | .undefined => (decode w matches .undefined)
  | .null => (decode w matches .null)
  | .boolean => (decode w matches .bool _)
  | .number => (decode w matches .number _)
  | .bigint => ∃ n, c.obj w = some (.big n)
  | .string => ∃ s, c.text w s
  | .never => False
  | .unknown => True
  | .objectKw => ∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)
  | .wellknownSym _ => False
  | .lit (.string s) => c.text w s
  | .lit (.number x) => c.isNumber w (fun n => (n == x) = true)
  | .lit (.boolean b) => decode w = .bool b
  | .lit (.bigint s) => ∃ n, c.obj w = some (.big n) ∧ toString n = s
  | .template head spans => ∃ s, c.text w s ∧ c.template s head spans
  | .polyThis owner => ∃ cls targs props, c.obj w = some (.record cls targs props) ∧ c.isSubclassOf cls owner = true
  | .«class» owner args =>
    ∃ cls targs props projArgs,
      c.obj w = some (.record cls targs props) ∧
      c.isSubclassOf cls owner = true ∧
      c.projectArgs cls targs owner = some projArgs ∧
      projArgs.length = args.length ∧
      ∀ j (hj : j ≤ k), ArgsVarianceFit (prev j hj) (c.variance owner) 0 projArgs args
  | .object members calls ctors si ni flags =>
    (calls = [] ∧ ctors = [] ∧ flags &&& 1 ≠ 0 ∧ (decode w matches .null | .undefined) = false) ∨
    (calls = [] ∧ ctors = [] ∧ c.admits ((flags >>> 3) &&& 15) w) ∨
    ((∃ o, c.obj w = some o ∧ (match o with | .str _ | .big _ | .i64Box _ => False | _ => True)) ∧
      (∀ m ∈ members, match c.memberProp w m with
        | some v => prev k (Nat.le_refl k) m.type v ∨ (m.flags &&& 1 ≠ 0 ∧ (decode v matches .undefined))
        | none => m.flags &&& 1 ≠ 0) ∧
      (calls = [] ∨ ((∃ props, c.obj w = some (.closure props)) ∧
        ∀ j (hj : j ≤ k), ∀ sig ∈ calls, CallSigHolds c (prev j hj) w sig)) ∧
      (ctors = [] ∨ ((∃ props, c.obj w = some (.closure props)) ∧
        ∀ j (hj : j ≤ k), ∀ sig ∈ ctors, CtorSigHolds c (prev j hj) w sig)) ∧
      (∀ i, si = some i → ∀ p ∈ c.ownProps w, prev k (Nat.le_refl k) i.valueType p.2) ∧
      (∀ i, ni = some i → ∀ x ∈ (match c.obj w with | some (.array xs) => xs | _ => []),
        ∃ v, x = some v ∧ prev k (Nat.le_refl k) i.valueType v))
  | .iface d args mask => c.admits mask w ∨ ∃ b, c.expandIface d args = some b ∧ R b w
  | .array elem _ => ∃ xs, c.obj w = some (.array xs) ∧ ∀ x ∈ xs, ∃ v, x = some v ∧ prev k (Nat.le_refl k) elem v
  | .tuple elems _ => ∃ xs, c.obj w = some (.array xs) ∧ Slots (prev k (Nat.le_refl k)) elems xs
  | .func sigs =>
    (∃ props, c.obj w = some (.closure props)) ∧
    ∀ j (hj : j ≤ k), ∀ sig ∈ sigs, CallSigHolds c (prev j hj) w sig
  | .union ms => ∃ m ∈ ms, R m w
  | .intersection ms => ∀ m ∈ ms, R m w
  | .tparam _ _ bound _ => bound = 0 ∨ R bound w
  | .delayed _ resolved => R resolved w
  | .enum _ memberName members =>
    ∃ m ∈ members, (memberName = "" ∨ m.name = memberName) ∧ (match m with
      | .number _ x => c.isNumber w (fun n => (n == x) = true)
      | .string _ s => c.text w s)
  | .machine k =>
    if k = 1 then c.isNumber w fun n => (n.floor == n) = true ∧ (-2147483648 : Float) ≤ n ∧ n ≤ 2147483647
    else if k = 2 then ∃ bits, c.obj w = some (.i64Box bits)
    else if k = 3 then (decode w matches .number _)
    else if k = 5 then c.isNumber w fun n => (n.floor == n) = true ∧ (0 : Float) ≤ n ∧ n ≤ 4294967295
    else False
  | .box inner => ∃ v, c.obj w = some (.cell v) ∧ prev k (Nat.le_refl k) inner v

def Step (c : Ctx) {k : Nat} (prev : (j : Nat) → j ≤ k → TypeId → Word → Prop)
    (R : TypeId → Word → Prop) (t : TypeId) (w : Word) : Prop :=
  Proper w ∧ ∃ e, c.types t = some e ∧ StepEntry c prev R w e

/-- Step-indexed denotation: `w` inhabits `t` for `k` value-constructor / call observation steps. -/
def DenotesK : Nat → Ctx → TypeId → Word → Prop
  | 0, _, _, w => Proper w
  | k + 1, c, t, w =>
    ∃ R : TypeId → Word → Prop,
      (∀ t' w', R t' w' → Step c (fun j (_ : j ≤ k) => DenotesK j c) R t' w') ∧ R t w
termination_by k => k
decreasing_by omega

/-- `w` inhabits type `t`: it passes every observation step `k`. -/
def Denotes (c : Ctx) (t : TypeId) (w : Word) : Prop :=
  ∀ k, DenotesK k c t w

/-! ## Basic fixed-point and step-indexing properties of the specification -/

theorem stepEntry_monoR {c : Ctx} {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R R' : TypeId → Word → Prop} (h : ∀ t v, R t v → R' t v) {w e}
    (hs : StepEntry c prev R w e) : StepEntry c prev R' w e := by
  cases e
  case iface => exact hs.imp_right fun ⟨b, hb, hr⟩ => ⟨b, hb, h _ _ hr⟩
  case union => obtain ⟨m, hm, hr⟩ := hs; exact ⟨m, hm, h _ _ hr⟩
  case intersection => exact fun m hm => h _ _ (hs m hm)
  case tparam => exact hs.imp_right (h _ _)
  case delayed => exact h _ _ hs
  case lit l => cases l <;> exact hs
  all_goals exact hs

theorem step_monoR {c : Ctx} {k : Nat} {prev : (j : Nat) → j ≤ k → TypeId → Word → Prop}
    {R R' : TypeId → Word → Prop} (h : ∀ t v, R t v → R' t v) {t w} :
    Step c prev R t w → Step c prev R' t w
  | ⟨hp, e, he, hs⟩ => ⟨hp, e, he, stepEntry_monoR h hs⟩

theorem denotesK_zero {c t w} : DenotesK 0 c t w ↔ Proper w := by unfold DenotesK; rfl

theorem denotesK_proper {c k t w} (h : DenotesK k c t w) : Proper w := by
  cases k with
  | zero => unfold DenotesK at h; exact h
  | succ k =>
    unfold DenotesK at h
    obtain ⟨R, hR, hw⟩ := h
    exact (hR t w hw).1

theorem denotesK_unfold {c k t w} (h : DenotesK (k + 1) c t w) :
    Step c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) t w := by
  unfold DenotesK at h
  obtain ⟨R, hR, hw⟩ := h
  exact step_monoR (fun t' w' hr => by unfold DenotesK; exact ⟨R, hR, hr⟩) (hR t w hw)

theorem denotesK_fold {c k t w}
    (hs : Step c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) t w) : DenotesK (k + 1) c t w := by
  unfold DenotesK
  refine ⟨fun t' w' => DenotesK (k + 1) c t' w' ∨ (t' = t ∧ w' = w), ?_, .inr ⟨rfl, rfl⟩⟩
  rintro t' w' (hd | ⟨rfl, rfl⟩)
  · exact step_monoR (fun _ _ => .inl) (denotesK_unfold hd)
  · exact step_monoR (fun _ _ => .inl) hs

theorem denotesK_coind {c k} (R : TypeId → Word → Prop)
    (hR : ∀ t w, R t w → Step c (fun j (_ : j ≤ k) => DenotesK j c) R t w) {t w} (h : R t w) :
    DenotesK (k + 1) c t w := by
  unfold DenotesK; exact ⟨R, hR, h⟩

theorem slots_mono {R R' : TypeId → Word → Prop} (h : ∀ t v, R t v → R' t v) :
    ∀ es xs, Slots R es xs → Slots R' es xs
  | [], _, hs => hs
  | e :: es, xs, hs => by
    unfold Slots at hs ⊢
    split
    · next hk =>
      rw [if_pos hk] at hs
      exact fun x hx => let ⟨v, hv, hr⟩ := hs x hx; ⟨v, hv, h _ _ hr⟩
    · next hk =>
      rw [if_neg hk] at hs
      cases xs with
      | nil => exact hs
      | cons x xs =>
        obtain ⟨⟨v, hv, hr⟩, rest⟩ := hs
        exact ⟨⟨v, hv, hr.imp_left (h _ _)⟩, slots_mono h es xs rest⟩

/-- Downward closure of step-indexed denotations: `DenotesK (k + 1) → DenotesK k`. -/
theorem denotesK_succ_le {c} : ∀ k t w, DenotesK (k + 1) c t w → DenotesK k c t w
  | 0, _, _, h => by unfold DenotesK; exact denotesK_proper h
  | k + 1, t, w, h => by
    refine denotesK_coind (fun t' w' => DenotesK (k + 2) c t' w') (fun t' w' hd => ?_) h
    obtain ⟨hp, e, he, hs⟩ := denotesK_unfold hd
    refine ⟨hp, e, he, ?_⟩
    have down : ∀ t'' v, DenotesK (k + 1) c t'' v → DenotesK k c t'' v := denotesK_succ_le k
    cases e
    case «class» owner args =>
      obtain ⟨cls, targs, props, projArgs, ho, hsub, hproj, hlen, hvar⟩ := hs
      exact ⟨cls, targs, props, projArgs, ho, hsub, hproj, hlen,
        fun j hj => hvar j (Nat.le_trans hj (Nat.le_succ k))⟩
    case object members calls ctors si ni flags =>
      rcases hs with htop | hadm | ⟨ho, hmem, hcall, hctor, hsi, hni⟩
      · exact .inl htop
      · exact .inr (.inl hadm)
      · refine .inr (.inr ⟨ho, fun m hm => ?_, ?_, ?_, fun i hi p hp => down _ _ (hsi i hi p hp), fun i hi x hx => ?_⟩)
        · have := hmem m hm
          revert this
          cases c.memberProp w' m with
          | none => exact id
          | some v => exact Or.imp_left (down _ _)
        · exact hcall.imp_right fun ⟨hc, hsigs⟩ => ⟨hc, fun j hj => hsigs j (Nat.le_trans hj (Nat.le_succ k))⟩
        · exact hctor.imp_right fun ⟨hc, hsigs⟩ => ⟨hc, fun j hj => hsigs j (Nat.le_trans hj (Nat.le_succ k))⟩
        · obtain ⟨v, hv, hd'⟩ := hni i hi x hx; exact ⟨v, hv, down _ _ hd'⟩
    case box =>
      obtain ⟨v, ho, hv⟩ := hs
      exact ⟨v, ho, down _ _ hv⟩
    case array elem ro =>
      obtain ⟨xs, hxs, hall⟩ := hs
      exact ⟨xs, hxs, fun x hx => let ⟨v, hv, hd'⟩ := hall x hx; ⟨v, hv, down _ _ hd'⟩⟩
    case tuple elems ro =>
      obtain ⟨xs, hxs, hsl⟩ := hs
      exact ⟨xs, hxs, slots_mono down _ _ hsl⟩
    case func sigs =>
      obtain ⟨hc, hsigs⟩ := hs
      exact ⟨hc, fun j hj => hsigs j (Nat.le_trans hj (Nat.le_succ k))⟩
    case lit l => cases l <;> exact hs
    all_goals exact hs

theorem denotesK_le {c t w} {j k : Nat} (hle : j ≤ k) (h : DenotesK k c t w) : DenotesK j c t w := by
  induction hle with
  | refl => exact h
  | step _ ih => exact ih (denotesK_succ_le _ _ _ h)

/-- Neither the exception marker nor the hole inhabits any type. -/
theorem denotes_proper {c t w} (h : Denotes c t w) : Proper w := denotesK_proper (h 0)

theorem never_empty {c t w} (hn : c.types t = some .never) : ¬ Denotes c t w := by
  intro h
  obtain ⟨-, e, he, hs⟩ := denotesK_unfold (h 1)
  rw [hn] at he; cases he; exact hs

theorem unknown_total {c t} (hu : c.types t = some .unknown) (w : Word) (hp : Proper w) : Denotes c t w := by
  intro k
  cases k with
  | zero => unfold DenotesK; exact hp
  | succ k => exact denotesK_fold ⟨hp, .unknown, hu, trivial⟩

/-- Finite pigeonhole with downward closure: a finite union inhabited at every step has a single arm inhabited at every step. -/
private theorem exists_mem_forall_of_forall_exists {α : Type} {P : α → Nat → Prop}
    (hdown : ∀ a {j k}, j ≤ k → P a k → P a j) :
    ∀ (xs : List α), (∀ k, ∃ a ∈ xs, P a k) → ∃ a ∈ xs, ∀ k, P a k
  | [], h => let ⟨_, hm, _⟩ := h 0; (List.not_mem_nil hm).elim
  | x :: xs, h => by
    by_cases hx : ∀ k, P x k
    · exact ⟨x, List.mem_cons_self, hx⟩
    · have ⟨k0, hnk0⟩ := Classical.not_forall.mp hx
      have hxs : ∀ k, ∃ a ∈ xs, P a k := by
        intro k
        obtain ⟨a, ha, hpa⟩ := h (max k k0)
        rcases List.mem_cons.mp ha with rfl | ha
        · exact absurd (hdown a (Nat.le_max_right k k0) hpa) hnk0
        · exact ⟨a, ha, hdown a (Nat.le_max_left k k0) hpa⟩
      obtain ⟨a, ha, hpa⟩ := exists_mem_forall_of_forall_exists hdown xs hxs
      exact ⟨a, List.mem_cons_of_mem _ ha, hpa⟩

private theorem slots_forall {c : Ctx} :
    ∀ es xs, (∀ k, Slots (DenotesK k c) es xs) → Slots (Denotes c) es xs
  | [], xs, h => h 0
  | e :: es, xs, h => by
    unfold Slots
    split
    · next hk =>
      intro x hx
      have h0 := h 0; unfold Slots at h0; rw [if_pos hk] at h0
      obtain ⟨v, hv, -⟩ := h0 x hx
      refine ⟨v, hv, fun k => ?_⟩
      have hk' := h k; unfold Slots at hk'; rw [if_pos hk] at hk'
      obtain ⟨v', hv', hd⟩ := hk' x hx
      rw [hv] at hv'; cases hv'; exact hd
    · next hk =>
      cases xs with
      | nil =>
        have h0 := h 0; unfold Slots at h0; rw [if_neg hk] at h0; exact h0
      | cons x xs =>
        have h0 := h 0; unfold Slots at h0; rw [if_neg hk] at h0
        obtain ⟨⟨v, hv, -⟩, -⟩ := h0
        refine ⟨⟨v, hv, ?_⟩, slots_forall es xs fun k => ?_⟩
        · by_cases hopt : e.kind = 2 ∧ (decode v matches .undefined)
          · exact .inr hopt
          · refine .inl fun k => ?_
            have hk' := h k; unfold Slots at hk'; rw [if_neg hk] at hk'
            obtain ⟨⟨v', hv', hd | ho⟩, -⟩ := hk'
            · rw [hv] at hv'; cases hv'; exact hd
            · rw [hv] at hv'; cases hv'; exact absurd ho hopt
        · have hk' := h k; unfold Slots at hk'; rw [if_neg hk] at hk'
          exact hk'.2

/-- Unfolding `Denotes` at `k = 1` (enough for every shallow tag / heap / class / guard observation). -/
theorem denotes_step1 {c t w} (h : Denotes c t w) :
    Proper w ∧ ∃ e, c.types t = some e ∧ StepEntry c (fun j (_ : j ≤ 0) => DenotesK j c) (DenotesK 1 c) w e :=
  denotesK_unfold (h 1)

/-- Full unfolding of `Denotes` for positive structural inspection (used by `GuardsAndSubtype.lean`). -/
theorem denotes_unfold_entry {c t w e} (h : Denotes c t w) (he : c.types t = some e) :
    Proper w ∧
    match e with
    | .union ms => ∃ m ∈ ms, Denotes c m w
    | .intersection ms => ∀ m ∈ ms, Denotes c m w
    | .tparam _ _ bound _ => bound = 0 ∨ Denotes c bound w
    | .delayed _ resolved => Denotes c resolved w
    | .box inner => ∃ v, c.obj w = some (.cell v) ∧ Denotes c inner v
    | .iface d args mask => c.admits mask w ∨ ∃ b, c.expandIface d args = some b ∧ Denotes c b w
    | .array elem _ => ∃ xs, c.obj w = some (.array xs) ∧ ∀ x ∈ xs, ∃ v, x = some v ∧ Denotes c elem v
    | .tuple elems _ => ∃ xs, c.obj w = some (.array xs) ∧ Slots (Denotes c) elems xs
    | _ => StepEntry c (fun j (_ : j ≤ 0) => DenotesK j c) (DenotesK 1 c) w e := by
  refine ⟨denotes_proper h, ?_⟩
  have atK : ∀ k, StepEntry c (fun j (_ : j ≤ k) => DenotesK j c) (DenotesK (k + 1) c) w e := by
    intro k
    obtain ⟨-, e', he', hs⟩ := denotesK_unfold (h (k + 1))
    rw [he] at he'; cases he'; exact hs
  cases e
  case union ms =>
    exact exists_mem_forall_of_forall_exists (P := fun m k => DenotesK k c m w)
      (fun m _ _ hle => denotesK_le hle) ms fun k =>
      let ⟨m, hm, hd⟩ := atK k; ⟨m, hm, denotesK_succ_le k m w hd⟩
  case intersection ms =>
    exact fun m hm k => denotesK_succ_le k m w (atK k m hm)
  case tparam o i bound d =>
    by_cases hb : bound = 0
    · exact .inl hb
    · exact .inr fun k => denotesK_succ_le k bound w ((atK k).resolve_left hb)
  case delayed s r =>
    exact fun k => denotesK_succ_le k r w (atK k)
  case box inner =>
    obtain ⟨v, ho, -⟩ := atK 0
    refine ⟨v, ho, fun k => ?_⟩
    obtain ⟨v', ho', hv⟩ := atK k
    rw [ho] at ho'; cases ho'
    exact hv
  case iface d args mask =>
    by_cases ha : c.admits mask w
    · exact .inl ha
    · obtain ⟨b, hb, -⟩ := (atK 0).resolve_left ha
      refine .inr ⟨b, hb, fun k => ?_⟩
      obtain ⟨b', hb', hd⟩ := (atK k).resolve_left ha
      rw [hb] at hb'; cases hb'
      exact denotesK_succ_le k b w hd
  case array elem ro =>
    obtain ⟨xs, hxs, -⟩ := atK 0
    refine ⟨xs, hxs, fun x hx => ?_⟩
    obtain ⟨xs0, hxs0, hall0⟩ := atK 0
    rw [hxs] at hxs0; cases hxs0
    obtain ⟨v, hv, -⟩ := hall0 x hx
    refine ⟨v, hv, fun k => ?_⟩
    obtain ⟨xsk, hxsk, hallk⟩ := atK k
    rw [hxs] at hxsk; cases hxsk
    obtain ⟨v', hv', hd⟩ := hallk x hx
    rw [hv] at hv'; cases hv'; exact hd
  case tuple elems ro =>
    obtain ⟨xs, hxs, -⟩ := atK 0
    refine ⟨xs, hxs, slots_forall elems xs fun k => ?_⟩
    obtain ⟨xsk, hxsk, hsl⟩ := atK k
    rw [hxs] at hxsk; cases hxsk; exact hsl
  all_goals exact atK 0

/-- The special words are pairwise distinct encodings. -/
theorem decode_specials : decode VAL_NULL matches .null ∧ decode VAL_UNDEFINED matches .undefined ∧
    decode VAL_TRUE matches .bool true ∧ decode VAL_EXCEPTION matches .exception := by decide

/-- `VAL_UNDEFINED` is a proper word. -/
theorem proper_undefined : Proper VAL_UNDEFINED := by
  have : decode VAL_UNDEFINED matches .undefined := decode_specials.2.1
  unfold Proper
  cases hd : decode VAL_UNDEFINED <;> simp [hd] at this ⊢

end LithFormal.Spec
