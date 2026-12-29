import LithFormal.Wire.TypsDecode

/-! The oracle of `compare-typs`: an independent decision of scalar subtyping over tags and literals, compared
with the TypeScript checker on every decoded pair. It shares no definition with the production checker, whose value
semantics is `Spec.Denotes`. `isSubDomain_sound` is what a positive answer means. -/
namespace LithFormal.EngineTypes

inductive Tag where
  | undef | nul | number | bool | string | bigint | object | array | function
  deriving DecidableEq

/-- What a tag or literal test observes. The payload identifies an equivalence class for
    strict literal equality (in particular the two number zeros coincide). -/
structure Observed where
  tag : Tag
  payload : Nat
  deriving DecidableEq

inductive Domain where
  | bottom | top | tag (k : Tag) | literal (v : Observed)
  | union (left right : Domain) | inter (left right : Domain)
  deriving DecidableEq

def Member (v : Observed) : Domain → Prop
  | .bottom => False
  | .top => True
  | .tag k => v.tag = k
  | .literal w => v = w
  | .union a b => Member v a ∨ Member v b
  | .inter a b => Member v a ∧ Member v b

private inductive Atom where
  | tag (k : Tag) | exact (v : Observed)

private def Atom.accepts (v : Observed) : Atom → Bool
  | .tag k => decide (v.tag = k)
  | .exact w => decide (v = w)

/-- Disjunction of conjunctions. The empty clause accepts every value. -/
private def atomsOfDomain : Domain → List (List Atom)
  | .bottom => []
  | .top => [[]]
  | .tag k => [[.tag k]]
  | .literal w => [[.exact w]]
  | .union a b => atomsOfDomain a ++ atomsOfDomain b
  | .inter a b => (atomsOfDomain a).flatMap fun x => (atomsOfDomain b).map fun y => x ++ y

private theorem accepts_iff (v : Observed) (d : Domain) :
    (∃ c ∈ atomsOfDomain d, ∀ a ∈ c, a.accepts v = true) ↔ Member v d := by
  induction d with
  | bottom | top | tag | literal => simp [atomsOfDomain, Member, Atom.accepts]
  | union a b ha hb =>
    rw [Member, ← ha, ← hb]
    simp only [atomsOfDomain, List.mem_append]
    grind
  | inter a b ha hb =>
    rw [Member, ← ha, ← hb]
    simp only [atomsOfDomain, List.mem_flatMap, List.mem_map]
    constructor
    · rintro ⟨_, ⟨x, hx, y, hy, rfl⟩, h⟩
      exact ⟨⟨x, hx, fun t ht => h t (List.mem_append_left _ ht)⟩,
             ⟨y, hy, fun t ht => h t (List.mem_append_right _ ht)⟩⟩
    · rintro ⟨⟨x, hx, h⟩, ⟨y, hy, h'⟩⟩
      exact ⟨x ++ y, ⟨x, hx, y, hy, rfl⟩, fun t ht =>
        (List.mem_append.mp ht).elim (h t) (h' t)⟩

/-- A literal implies its tag; equal scalar observations imply each other. -/
private def implies : Atom → Atom → Bool
  | .tag k, .tag j => decide (k = j)
  | .exact v, .tag k => decide (v.tag = k)
  | .exact v, .exact w => decide (v = w)
  | _, _ => false

private theorem implies_sound {a b v} (h : implies a b) (hv : a.accepts v) :
    b.accepts v := by
  cases a <;> cases b <;> simp_all [implies, Atom.accepts]

/-- Whether two atoms can both accept the same value. -/
private def atomCompatible : Atom → Atom → Bool
  | .tag k, .tag j => decide (k = j)
  | .exact v, .tag k => decide (v.tag = k)
  | .tag k, .exact v => decide (v.tag = k)
  | .exact v, .exact w => decide (v = w)

private theorem atomCompatible_of_accepts {a b v} (ha : a.accepts v = true) (hb : b.accepts v = true) :
    atomCompatible a b = true := by
  cases a <;> cases b <;> simp_all [atomCompatible, Atom.accepts]

/-- Whether a conjunction clause has no pairwise conflicting tag or literal atoms. -/
private def clauseSatisfiable (c : List Atom) : Bool :=
  c.all fun a => c.all fun b => atomCompatible a b

private theorem clauseSatisfiable_of_accepts {c v} (h : ∀ a ∈ c, a.accepts v = true) :
    clauseSatisfiable c = true := by
  simp only [clauseSatisfiable, List.all_eq_true]
  intro a ha b hb
  exact atomCompatible_of_accepts (h a ha) (h b hb)

def isSubDomain (s t : Domain) : Bool :=
  decide (s = t) ||
    ((atomsOfDomain s).filter clauseSatisfiable).all fun x =>
      (atomsOfDomain t).any fun y => y.all fun b => x.any fun a => implies a b

theorem isSubDomain_sound {s t v} (h : isSubDomain s t) (hv : Member v s) : Member v t := by
  simp only [isSubDomain, Bool.or_eq_true, decide_eq_true_eq] at h
  obtain rfl | h := h
  · exact hv
  obtain ⟨x, hx, hxs⟩ := (accepts_iff v s).mpr hv
  have hxf : x ∈ (atomsOfDomain s).filter clauseSatisfiable :=
    List.mem_filter.mpr ⟨hx, clauseSatisfiable_of_accepts hxs⟩
  simp only [List.all_eq_true, List.any_eq_true] at h
  obtain ⟨y, hy, hys⟩ := h x hxf
  refine (accepts_iff v t).mp ⟨y, hy, ?_⟩
  intro b hb
  obtain ⟨a, ha, hab⟩ := hys b hb
  exact implies_sound hab (hxs a ha)

private def enumDomain (selected : Option Nat) (members : List (Nat × Observed)) : Domain :=
  (members.filter fun (name, _) => selected.all (· == name)).foldr (fun (_, v) d => .union (.literal v) d) .bottom

/-- Precision of the value-set domain decoded for a `SEC_TYPES` entry:
- `exact` (`E`): value set matches the TS subtype checker in both directions;
- `void` (`V`): contains `void` (`undefined <: void`, but TS refuses `void <: undefined`);
- `nominal` (`N`): enum type (nominal in TS: `Enum <: underlying`, but not `underlying <: Enum` or `E1 <: E2`);
- `over` (`O`): coarse over-approximation (`array`, `func`, `tparam`, `machine`, or mixed `void`+`nominal`).

Forward soundness (`Lean=0 ∧ TS=1`) is checked across all pairs `{E,V,N,O} × {E,V,N,O}`.
Reverse completeness (`Lean=1 ∧ TS=0`) is checked across `(E, E)`, `(E, V)`, `(N, E)`, `(N, V)`. -/
private inductive Mode where
  | exact | void | nominal | over
  deriving DecidableEq

private def Mode.code : Mode → String
  | .exact => "E"
  | .void => "V"
  | .nominal => "N"
  | .over => "O"

private def combineUnion : Mode → Mode → Mode
  | .exact, m | m, .exact => m
  | .void, .void => .void
  | .nominal, .nominal => .nominal
  | _, _ => .over

private def combineInter : Mode → Mode → Mode
  | .exact, .exact => .exact
  | .exact, .void | .void, .exact | .void, .void => .void
  | _, _ => .over

private def numberWord (lo hi : UInt32) : Observed :=
  let bits := lo.toNat + hi.toNat * 2^32
  ⟨.number, if bits == 2^63 then 0 else bits⟩

private def decodeEnum (words : Array UInt32) : Option Domain := do
  let selected := (← words[1]?).toNat
  let mut cursor := 3
  let mut members := []
  for _ in [:(← words[2]?).toNat] do
    let name := (← words[cursor]?).toNat
    let kind := (← words[cursor + 1]?).toNat
    let lo ← words[cursor + 2]?
    let value ← match kind with
      | 1 => pure (Observed.mk .string lo.toNat)
      | 2 => pure (numberWord lo (← words[cursor + 3]?))
      | _ => none
    members := (name, value) :: members
    cursor := cursor + (if kind == 2 then 4 else 3)
  return enumDomain (if selected == 0 then none else some selected) members.reverse

private def scalarDomain (e : Wire.Entry) : Option (Domain × Mode) := do
  match e.tag.toNat with
  | 1 => return (.tag .undef, .void)
  | 2 => return (.tag .undef, .exact)
  | 3 => return (.tag .nul, .exact)
  | 4 => return (.union (.literal ⟨.bool, 0⟩) (.literal ⟨.bool, 1⟩), .exact)
  | 5 => return (.tag .number, .exact)
  | 6 => return (.tag .bigint, .exact)
  | 7 => return (.tag .string, .exact)
  | 8 => return (.bottom, .exact)
  | 9 => return (.top, .exact)
  | 10 => return (.union (.tag .object) (.union (.tag .array) (.tag .function)), .exact)
  | 18 => return (.tag .array, .over)
  | 20 => return (.tag .function, .over)
  | 25 => return (← decodeEnum e.operands, .nominal)
  | 26 =>
    let kind := (← e.operands[0]?).toNat
    if kind == 1 || kind == 3 || kind == 5 then return (.tag .number, .over)
    else none
  | 12 =>
    let kind := (← e.operands[0]?).toNat
    let lo := (← e.operands[1]?).toNat
    match kind with
    | 1 => return (.literal ⟨.string, lo⟩, .exact)
    | 2 => return (.literal (numberWord lo.toUInt32 (← e.operands[2]?)), .exact)
    | 3 => return (.literal ⟨.bool, lo⟩, .exact)
    | 4 => return (.literal ⟨.bigint, lo⟩, .exact)
    | _ => none
  | _ => none

private def decodeDomain (s : Wire.Section) (path : List Nat) (id : Nat) : Nat → Option (Domain × Mode)
  | 0 => none
  | fuel + 1 => do
    if id == 0 || path.contains id then none else
      let e ← s.entries[id - 1]?
      let child := fun (word : UInt32) => decodeDomain s (id :: path) word.toNat fuel
      match e.tag.toNat with
      | 21 | 22 =>
        let members ← (e.operands.toList.drop 1).mapM child
        if e.tag == 21 then
          return members.foldr (fun (d, m) (ad, am) => (Domain.union d ad, combineUnion m am)) (.bottom, .exact)
        else
          return members.foldr (fun (d, m) (ad, am) => (Domain.inter d ad, combineInter m am)) (.top, .exact)
      | 23 =>
        let bound ← e.operands[3]?
        if bound == 0 then return (.top, .over)
        else do
          let (d, _) ← child bound
          return (d, .over)
      | 24 => child (← e.operands[1]?)
      | _ => scalarDomain e

/-- Compare concrete decoded pairs from an actual SEC_TYPES section. IDs for
    literal strings and decimal bigint spellings are local to this section.
    Each line is `<id> <mode> <bits>`, with `<mode>` in `{E, V, N, O}`. -/
def scalarPairs (s : Wire.Section) : String := Id.run do
  let mut rows := #[]
  for i in [:s.entries.size] do
    if let some (d, m) := decodeDomain s [] (i + 1) (s.entries.size + 1) then
      rows := rows.push (i + 1, m, d)
  let mut lines := #[]
  for (i, m, a) in rows do
    let answers := rows.map fun (_, _, b) => if isSubDomain a b then "1" else "0"
    lines := lines.push (s!"{i} {m.code} " ++ String.join answers.toList)
  return String.intercalate "\n" lines.toList

def compareFile (path : String) : IO Unit := do
  match Wire.decode (← IO.FS.readBinFile path) with
  | .ok s => IO.println (scalarPairs s)
  | .error msg => throw (IO.userError msg)

end LithFormal.EngineTypes
