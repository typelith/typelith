import Std
import LithFormal.AbiSpec
import LithFormal.EmitTs

namespace LithFormal.EngineValueOpt
open Abi
abbrev Word := BitVec 64

def isNaN (x : Word) : Bool := (0x7ff0000000000000 < x && x < 0x8000000000000000) || 0xfff0000000000000 < x
def canon (x : Word) : Word := if isNaN x then CANONICAL_NAN else x
def box (x : Word) : Word := canon x + DOUBLE_OFFSET

theorem boxDecode (x : Word) : box x - DOUBLE_OFFSET = canon x := BitVec.add_sub_cancel _ _
/-- A configurable data property after name resolution. A hole records absence,
never a change to TypeInfo membership. Some VAL_UNDEFINED is a real entry. -/
structure Member where
  slot : Word
  ext : Option Word
  deriving DecidableEq

/-- Physical effects after permission and representation checks. A setter's
nested stores are themselves steps. Rejected operations have no store. -/
inductive PropertyWrite where
  | slot (v : Word) -- direct, initialization, narrow and hot slot writes
  | put (v : Word) -- keyed set, including ext_set and re-add
  | ext (v : Word) -- extension insertion or replacement
  | delete
  | unchanged

def applyWrite (declared : Bool) (m : Member) : PropertyWrite → Member
  | .slot v => if declared then { m with slot := v } else m
  | .put v => if declared then { m with slot := v } else { m with ext := some v }
  | .ext v => if declared then m else { m with ext := some v }
  | .delete => if declared then { m with slot := VAL_HOLE } else { m with ext := none }
  | .unchanged => m

abbrev StaticMembers := Nat → String → Bool
abbrev Properties := String → Member
abbrev Store := String × PropertyWrite

def allocate : Properties := fun _ => ⟨VAL_HOLE, none⟩

def step (members : StaticMembers) (tid : Nat) (s : Properties) (op : Store) : Properties :=
  fun k => if k = op.1 then applyWrite (members tid k) (s k) op.2 else s k

def Separated (members : StaticMembers) (tid : Nat) (s : Properties) : Prop :=
  ∀ k, (members tid k = true → (s k).ext = none) ∧
       (members tid k = false → (s k).slot = VAL_HOLE)

theorem step_preserves {members tid s} (hs : Separated members tid s) (op : Store) :
    Separated members tid (step members tid s op) := by
  intro k
  have prior := hs k
  by_cases e : k = op.1
  · simp only [step, if_pos e]
    cases h : members tid k <;> cases op.2 <;> simp_all [applyWrite]
  · simpa [step, e] using prior

theorem trace_separated (members : StaticMembers) (tid : Nat) (ops : List Store) :
    Separated members tid (ops.foldl (step members tid) allocate) := by
  have init : Separated members tid allocate := by simp [Separated, allocate]
  generalize allocate = start at init ⊢
  induction ops generalizing start with
  | nil => exact init
  | cons op xs ih => exact ih _ (step_preserves init op)

/-- Includes holes, writes to other names, and arbitrary setter re-entry. -/
theorem _root_.LithFormal.WriteSafety.slotExtDisjoint (members : StaticMembers) (tid : Nat)
    (ops : List Store) (k : String) :
    let m := ops.foldl (step members tid) allocate k
    (members tid k = true → m.ext = none) ∧ (m.slot ≠ VAL_HOLE → m.ext = none) := by
  have inv := trace_separated members tid ops
  have h := inv k
  cases e : members tid k <;> simp_all

/-- ECMAScript compares infinities and finite numbers in sign/magnitude order.
The rank collapses both zeros. NaNs are unordered regardless of sign or payload. -/
def rank (x : Word) : Int :=
  if x < 0x8000000000000000 then x.toNat else -((x.toNat - 2^63 : Nat) : Int)

def jsCmp (x y : Word) : Option Ordering :=
  if isNaN x || isNaN y then none else some (compare (rank x) (rank y))

def ordered (p : Int → Int → Bool) (x y : Word) :=
  !(isNaN x || isNaN y) && p (rank x) (rank y)

private theorem cmpCases (x y : Word) :
    (jsCmp x y = some .lt ↔ ordered (· < ·) x y) ∧
    (jsCmp x y = some .eq ↔ ordered (· == ·) x y) ∧
    (jsCmp x y = some .gt ↔ ordered (· > ·) x y) := by
  simp [jsCmp, ordered, compare, compareOfLessAndEq]
  split <;> simp_all
  split <;> simp_all <;> omega

theorem gvnLT (x y : Word) : jsCmp x y = some .lt ↔ ordered (· < ·) x y := (cmpCases x y).1
theorem gvnEQ (x y : Word) : jsCmp x y = some .eq ↔ ordered (· == ·) x y := (cmpCases x y).2.1
theorem gvnGT (x y : Word) : jsCmp x y = some .gt ↔ ordered (· > ·) x y := (cmpCases x y).2.2
theorem gvnNE (x y : Word) : jsCmp x y ≠ some .eq ↔ !ordered (· == ·) x y := by
  simp [gvnEQ]
theorem gvnLE (x y : Word) :
    (jsCmp x y = some .lt ∨ jsCmp x y = some .eq) ↔ ordered (· ≤ ·) x y := by
  cases hx : isNaN x <;> cases hy : isNaN y <;> simp [gvnLT, gvnEQ, ordered, hx, hy] <;> omega
theorem gvnGE (x y : Word) :
    (jsCmp x y = some .gt ∨ jsCmp x y = some .eq) ↔ ordered (· ≥ ·) x y := by
  cases hx : isNaN x <;> cases hy : isNaN y <;> simp [gvnGT, gvnEQ, ordered, hx, hy] <;> omega

/-- The IEEE addition path for a zero right operand under ties-to-even. A NaN
is quieted, two negative zeros give negative zero, mixed zeros give positive zero.
Subtraction flips the right sign before the same path. -/
def addZero (x : Word) (negative : Bool) : Word :=
  if isNaN x then x ||| 0x0008000000000000
  else if x = 0x8000000000000000 && !negative then 0 else x

theorem gvnSignalingWitness :
    let x : Word := 0x7ff0000000000001
    addZero x true = 0x7ff8000000000001 ∧ addZero x true ≠ x := by decide

/-- Binary64 round-to-nearest, ties-to-even on an integral magnitude. There are
53 significant bits, so discard log2(n)-52 low bits, rounding the quotient. -/
def roundedMagnitude (n : Nat) : Nat :=
  let unit := 2 ^ (n.log2 - 52)
  let q := n / unit
  let twice := 2 * (n % unit)
  (if twice > unit || (twice == unit && q % 2 == 1) then q + 1 else q) * unit

private theorem exactMagnitude (n : Nat) (h : n < 2^53) : roundedMagnitude n = n := by
  by_cases hz : n = 0
  · subst n; decide
  have hl := (Nat.log2_lt hz).mpr h
  simp [roundedMagnitude, show n.log2 - 52 = 0 by omega, Nat.mod_one]

def roundedInt (z : Int) : Int :=
  if z < 0 then -(roundedMagnitude z.natAbs : Int) else roundedMagnitude z.natAbs

private theorem exactInt (z : Int) (h : z.natAbs < 2^53) : roundedInt z = z := by
  rw [roundedInt, exactMagnitude _ h]
  split <;> omega

theorem narrowAdd (a b : Int) (h : (a+b).natAbs ≤ 2^53-1) :
    roundedInt (a+b) = a+b := exactInt _ (by omega)

theorem narrowSub (a b : Int) (h : (a-b).natAbs ≤ 2^53-1) :
    roundedInt (a-b) = a-b := exactInt _ (by omega)

/-- The guard in binop also rejects zero times a negative operand (negative zero). -/
theorem narrowMul (a b : Int) (h : (a*b).natAbs ≤ 2^53-1)
    (hz : ¬ ((a = 0 ∧ b < 0) ∨ (b = 0 ∧ a < 0))) :
    roundedInt (a*b) = a*b ∧ (a*b = 0 → 0 ≤ a ∧ 0 ≤ b) := by
  refine ⟨exactInt _ (by omega), ?_⟩
  intro zero
  rcases Int.mul_eq_zero.mp zero with ha | hb <;> omega

theorem narrowNeg (a : Int) (h : a.natAbs < 2^53) (nz : a ≠ 0) :
    roundedInt (-a) = -a ∧ -a ≠ 0 := ⟨exactInt _ (by simpa using h), by omega⟩

theorem narrowMod (a b : Int) (ha : 0 ≤ a) (hb : 0 < b) (h : min a (b-1) < 2^53) :
    roundedInt (a.tmod b) = a % b := by
  rw [Int.tmod_eq_emod_of_nonneg ha]
  apply exactInt
  have lo := Int.emod_nonneg a (by omega : b ≠ 0)
  have hi := Int.emod_lt_of_pos a hb
  by_cases small : a < b
  · rw [Int.emod_eq_of_lt ha small]; omega
  · omega

theorem satStep (a d : Int) (ha : -2^53 ≤ a ∧ a ≤ 2^53) (hd : d = 1 ∨ d = -1) :
    roundedInt (a+d) = max (-(2^53)) (min (2^53) (a+d)) := by
  by_cases mid : (a+d).natAbs < 2^53
  · rw [exactInt _ mid]; omega
  · have extremes : a+d = 9007199254740992 ∨ a+d = -9007199254740992 ∨
         a+d = 9007199254740993 ∨ a+d = -9007199254740993 := by omega
    rcases extremes with eq | eq | eq | eq <;> rw [eq] <;> decide

/-- Signed integral Number conversion modulo 2^32, including negative dividends. -/
theorem truncToInt32 (x : Int) :
    (BitVec.ofInt 64 x).setWidth 32 = BitVec.ofInt 32 (x % 2^32) := by
  apply BitVec.eq_of_toNat_eq
  simp [BitVec.toNat_setWidth, BitVec.toNat_ofInt, Int.emod_emod_of_dvd]
  omega

private abbrev trunc32 (x : Int) := (BitVec.ofInt 64 x).setWidth 32
abbrev js32 (x : Int) := BitVec.ofInt 32 (x % 2^32)

theorem bitAnd (a b : Int) :
    (trunc32 a &&& trunc32 b) = (js32 a &&& js32 b) := by
  simp only [trunc32, js32, truncToInt32]

theorem bitOr (a b : Int) :
    (trunc32 a ||| trunc32 b) = (js32 a ||| js32 b) := by
  simp only [trunc32, js32, truncToInt32]

theorem bitXor (a b : Int) :
    (trunc32 a ^^^ trunc32 b) = (js32 a ^^^ js32 b) := by
  simp only [trunc32, js32, truncToInt32]

theorem shiftLeft (a b : Int) :
    (trunc32 a <<< (trunc32 b &&& 31)) = (js32 a <<< (js32 b &&& 31)) := by
  simp only [trunc32, js32, truncToInt32]

theorem shiftRight (a b : Int) :
    ((trunc32 a).sshiftRight (trunc32 b &&& 31).toNat) = ((js32 a).sshiftRight (js32 b &&& 31).toNat) := by
  simp only [trunc32, js32, truncToInt32]

theorem unsignedShiftRight (a b : Int) :
    (trunc32 a >>> (trunc32 b &&& 31)) = (js32 a >>> (js32 b &&& 31)) := by
  simp only [trunc32, js32, truncToInt32]

theorem bitNot (a : Int) :
    (~~~(trunc32 a)) = (~~~(js32 a)) := by
  simp only [trunc32, js32, truncToInt32]

/-! ## Rewrite-admission predicates

The passes (m3-gvn-fold, m3-narrow-int, m4-peephole-drc) stay handwritten; the
decision whether a rewrite is admissible is generated from here. Each predicate
is tied to the theorem above that justifies the rewrite it admits. Interval
bounds are modelled as exact integers (the TypeScript bounds are f64 values
below 2^53, where the arithmetic is exact or rounds monotonically). -/

open LithFormal.EmitTs
set_option lith.tsFile "mir/optimization/opt-rules.gen.ts"

/-- A JS number as its IEEE-754 bit pattern, with JavaScript's comparisons. -/
def JsNum := Word
ts_type JsNum => "number" from ""

instance : LT JsNum := ⟨fun x y => ordered (· < ·) x y = true⟩
instance : LE JsNum := ⟨fun x y => ordered (· ≤ ·) x y = true⟩
instance (x y : JsNum) : Decidable (x < y) := inferInstanceAs (Decidable (_ = true))
instance (x y : JsNum) : Decidable (x ≤ y) := inferInstanceAs (Decidable (_ = true))
instance : BEq JsNum := ⟨fun x y => ordered (· == ·) x y⟩

ts_const BOP_ADD : Nat := 1 from "hir/schema.ts"
ts_const BOP_SUB : Nat := 2 from "hir/schema.ts"
ts_const BOP_LT : Nat := 15 from "hir/schema.ts"
ts_const BOP_LE : Nat := 16 from "hir/schema.ts"
ts_const BOP_GT : Nat := 17 from "hir/schema.ts"
ts_const BOP_GE : Nat := 18 from "hir/schema.ts"

/-- `x + (-0)` and `x - (+0)` return x. A NaN stays a NaN whose payload JavaScript cannot
observe; the bit pattern may change (gvnSignalingWitness), so the theorem covers non-NaN x. -/
ts_def zeroIdentity (sub : Nat) (negativeZero : Bool) : Bool :=
  (sub == BOP_ADD && negativeZero) || (sub == BOP_SUB && !negativeZero)

theorem zeroIdentity_sound {sub negativeZero} (h : zeroIdentity sub negativeZero = true) (x : Word)
    (hx : isNaN x = false) : addZero x (if sub == BOP_SUB then !negativeZero else negativeZero) = x := by
  have neg : (if sub == BOP_SUB then !negativeZero else negativeZero) = true := by
    simp only [zeroIdentity, Bool.or_eq_true, Bool.and_eq_true, beq_iff_eq, Bool.not_eq_true'] at h
    rcases h with ⟨rfl, rfl⟩ | ⟨rfl, rfl⟩ <;> decide
  rw [neg]
  simp [addZero, hx]

/-- Folds a comparison of two number constants; undefined for other operators. -/
ts_def foldCompare (sub : Nat) (x y : JsNum) : Option Bool :=
  if sub == BOP_LT then some (x < y)
  else if sub == BOP_LE then some (x ≤ y)
  else if sub == BOP_GT then some (x > y)
  else if sub == BOP_GE then some (x ≥ y)
  else none

private theorem cmpUnfold (x y : JsNum) :
    (decide (x < y) = decide (jsCmp x y = some .lt)) ∧
    (decide (x ≤ y) = decide (jsCmp x y = some .lt ∨ jsCmp x y = some .eq)) ∧
    (decide (y < x) = decide (jsCmp x y = some .gt)) ∧
    (decide (y ≤ x) = decide (jsCmp x y = some .gt ∨ jsCmp x y = some .eq)) ∧
    ((x == y) = decide (jsCmp x y = some .eq)) := by
  have gt : ordered (· < ·) y x = ordered (· > ·) x y := by simp [ordered, Bool.or_comm]
  have ge : ordered (· ≤ ·) y x = ordered (· ≥ ·) x y := by simp [ordered, Bool.or_comm]
  refine ⟨decide_eq_decide.mpr (gvnLT x y).symm, decide_eq_decide.mpr (gvnLE x y).symm,
    decide_eq_decide.mpr ?_, decide_eq_decide.mpr ?_, ?_⟩
  · show ordered (· < ·) y x = true ↔ _
    rw [gt]; exact (gvnGT x y).symm
  · show ordered (· ≤ ·) y x = true ↔ _
    rw [ge]; exact (gvnGE x y).symm
  · show ordered (· == ·) x y = _
    have := gvnEQ x y
    by_cases q : jsCmp x y = some .eq <;> simp_all

theorem foldCompare_sound (x y : JsNum) :
    foldCompare BOP_LT x y = some (decide (jsCmp x y = some .lt)) ∧
    foldCompare BOP_LE x y = some (decide (jsCmp x y = some .lt ∨ jsCmp x y = some .eq)) ∧
    foldCompare BOP_GT x y = some (decide (jsCmp x y = some .gt)) ∧
    foldCompare BOP_GE x y = some (decide (jsCmp x y = some .gt ∨ jsCmp x y = some .eq)) ∧
    ∀ sub, sub ≠ BOP_LT → sub ≠ BOP_LE → sub ≠ BOP_GT → sub ≠ BOP_GE → foldCompare sub x y = none := by
  obtain ⟨lt, le, gt, ge, -⟩ := cmpUnfold x y
  refine ⟨?_, ?_, ?_, ?_, fun sub a b c d => ?_⟩ <;>
    simp_all [foldCompare, BOP_LT, BOP_LE, BOP_GT, BOP_GE]

/-- Folds `===` / `!==` (`strict` selects `===`) of two number constants. -/
ts_def foldStrictEq (strict : Bool) (x y : JsNum) : Bool :=
  (x == y) == strict

theorem foldStrictEq_sound (strict : Bool) (x y : JsNum) :
    foldStrictEq strict x y = (decide (jsCmp x y = some .eq) == strict) := by
  simp [foldStrictEq, (cmpUnfold x y).2.2.2.2]

/-- Bounds of a number known to be an exact integer below 2^53 in magnitude. -/
ts_def SAFE_INT : Int := 2 ^ 53 - 1
/-- The clamp bound of a saturating `x ± 1`. -/
ts_def INT_LIMIT : Int := 2 ^ 53

theorem safeInt_exact {x : Int} (lo : -SAFE_INT ≤ x) (hi : x ≤ SAFE_INT) : roundedInt x = x :=
  exactInt _ (by simp only [SAFE_INT] at lo hi; omega)

/-- 2^53 + 1 rounds back to 2^53: the bound a saturating step clamps to. -/
theorem intLimit_saturates :
    roundedInt (INT_LIMIT + 1) = INT_LIMIT ∧ roundedInt (-INT_LIMIT - 1) = -INT_LIMIT := by
  decide

/-- An interval of integers on which f64 arithmetic is exact (+, -, * results). -/
ts_def exactRange (lo hi : Int) : Bool :=
  -SAFE_INT ≤ lo && hi ≤ SAFE_INT && lo ≤ hi

ts_def SAFE_INT32_F32 : Int := 2 ^ 23 - 1
ts_def SAFE_INT32_REG : Int := 2 ^ 24 - 1

ts_def exactRangeFor (width : Nat) (lo hi : Int) : Bool :=
  if width == 32 then -SAFE_INT32_F32 ≤ lo && hi ≤ SAFE_INT32_F32 && lo ≤ hi
  else width == 64 && exactRange lo hi

theorem exactRange_exact {lo hi x} (h : exactRange lo hi = true) (hl : lo ≤ x) (hh : x ≤ hi) :
    roundedInt x = x := by
  simp only [exactRange, SAFE_INT, Bool.and_eq_true, decide_eq_true_eq] at h
  exact exactInt _ (by omega)

theorem exactRange_add {alo ahi blo bhi a b} (h : exactRange (alo + blo) (ahi + bhi) = true)
    (ha : alo ≤ a ∧ a ≤ ahi) (hb : blo ≤ b ∧ b ≤ bhi) :
    roundedInt (a + b) = a + b ∧ alo + blo ≤ a + b ∧ a + b ≤ ahi + bhi := by
  simp only [exactRange, SAFE_INT, Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨narrowAdd a b (by omega), by omega, by omega⟩

theorem exactRange_sub {alo ahi blo bhi a b} (h : exactRange (alo - bhi) (ahi - blo) = true)
    (ha : alo ≤ a ∧ a ≤ ahi) (hb : blo ≤ b ∧ b ≤ bhi) :
    roundedInt (a - b) = a - b ∧ alo - bhi ≤ a - b ∧ a - b ≤ ahi - blo := by
  simp only [exactRange, SAFE_INT, Bool.and_eq_true, decide_eq_true_eq] at h
  exact ⟨narrowSub a b (by omega), by omega, by omega⟩

/-- An interval within the saturation bounds ±2^53 (clamped `x ± 1`, widening). -/
ts_def clampedRange (lo hi : Int) : Bool :=
  -INT_LIMIT ≤ lo && hi ≤ INT_LIMIT && lo ≤ hi

theorem clampedRange_bounds {lo hi x} (h : clampedRange lo hi = true) (hl : lo ≤ x) (hh : x ≤ hi) :
    -2^53 ≤ x ∧ x ≤ 2^53 := by
  simp only [clampedRange, INT_LIMIT, Bool.and_eq_true, decide_eq_true_eq] at h
  omega

/-- A product of the two intervals may be zero times a negative number, i.e. -0. -/
ts_def mulMayBeNegZero (aLo aHi bLo bHi : Int) : Bool :=
  (aLo ≤ 0 && 0 ≤ aHi && bLo < 0) || (bLo ≤ 0 && 0 ≤ bHi && aLo < 0)

theorem mulMayBeNegZero_sound {aLo aHi bLo bHi a b} (h : mulMayBeNegZero aLo aHi bLo bHi = false)
    (ha : aLo ≤ a ∧ a ≤ aHi) (hb : bLo ≤ b ∧ b ≤ bHi) (hr : (a * b).natAbs ≤ 2^53 - 1) :
    roundedInt (a * b) = a * b ∧ (a * b = 0 → 0 ≤ a ∧ 0 ≤ b) := by
  simp only [mulMayBeNegZero, Bool.or_eq_false_iff, Bool.and_eq_false_iff, decide_eq_false_iff_not] at h
  exact narrowMul a b hr (by omega)

/-- `%` stays integral: non-negative dividend and divisor at least 1 (no -0, no division by 0). -/
ts_def modAdmits (aLo bLo : Int) : Bool :=
  0 ≤ aLo && 1 ≤ bLo

theorem modAdmits_sound {aLo bLo a b} (h : modAdmits aLo bLo = true) (ha : aLo ≤ a) (hb : bLo ≤ b)
    (hm : min a (b - 1) < 2^53) : roundedInt (a.tmod b) = a % b := by
  simp only [modAdmits, Bool.and_eq_true, decide_eq_true_eq] at h
  exact narrowMod a b (by omega) (by omega) hm

/-- Negation stays integral when the interval excludes 0 (no -0). -/
ts_def negAdmits (lo hi : Int) : Bool :=
  0 < lo || hi < 0

theorem negAdmits_sound {lo hi a} (h : negAdmits lo hi = true) (ha : lo ≤ a ∧ a ≤ hi)
    (hr : a.natAbs < 2^53) : roundedInt (-a) = -a ∧ -a ≠ 0 := by
  simp only [negAdmits, Bool.or_eq_true, decide_eq_true_eq] at h
  exact narrowNeg a hr (by omega)

/-- A step of exactly +1 or -1 (the saturating loop counter `x ± 1`). -/
private ts_def unitStep (lo hi : Int) : Bool :=
  lo == hi && (lo == 1 || lo == -1)

theorem unitStep_sound {lo hi a d} (h : unitStep lo hi = true) (hd : lo ≤ d ∧ d ≤ hi)
    (ha : -2^53 ≤ a ∧ a ≤ 2^53) : roundedInt (a + d) = max (-(2^53)) (min (2^53) (a + d)) := by
  simp only [unitStep, Bool.and_eq_true, Bool.or_eq_true, beq_iff_eq] at h
  exact satStep a d ha (by omega)

/-! ## Integer interval transfer of m3-narrow-int

An interval is exact integers `[lo, hi]`; `none` is TOP (maybe fractional, NaN, -0 or beyond ±2^53). Results go through
`exactRange` like the pass's `range()`. The bitwise results are the int32 model above (`js32`, the ECMAScript
ToInt32 of an integer); `>>>` is its uint32. The `binopRange_*` and `unopRange_*` theorems tie each transfer function to that model. -/

ts_const BOP_MUL : Nat := 3 from "hir/schema.ts"
ts_const BOP_MOD : Nat := 5 from "hir/schema.ts"
ts_const BOP_BIT_OR : Nat := 7 from "hir/schema.ts"
ts_const BOP_BIT_XOR : Nat := 8 from "hir/schema.ts"
ts_const BOP_BIT_AND : Nat := 9 from "hir/schema.ts"
ts_const BOP_SHL : Nat := 10 from "hir/schema.ts"
ts_const BOP_SHR : Nat := 11 from "hir/schema.ts"
ts_const BOP_USHR : Nat := 12 from "hir/schema.ts"
ts_const BOP_EQ : Nat := 13 from "hir/schema.ts"
ts_const BOP_NE : Nat := 14 from "hir/schema.ts"
ts_const UOP_NEG : Nat := 2 from "hir/schema.ts"
ts_const UOP_BIT_NOT : Nat := 4 from "hir/schema.ts"

/-- Which strict equality a `strict.eq` sub-operation is: `===` (true), `!==` (false), or neither. -/
ts_def strictEqSense (sub : Nat) : Option Bool :=
  if sub == BOP_EQ then some true else if sub == BOP_NE then some false else none

theorem strictEqSense_sound {sub strict} (h : strictEqSense sub = some strict) :
    ((sub = BOP_EQ ∧ strict = true) ∨ (sub = BOP_NE ∧ strict = false)) ∧
    ∀ x y : JsNum, foldStrictEq strict x y = (decide (jsCmp x y = some .eq) == strict) := by
  refine ⟨?_, fun x y => foldStrictEq_sound strict x y⟩
  unfold strictEqSense at h
  split at h
  · simp_all
  · split at h <;> simp_all

/-- An integer interval. -/
structure IntRange where
  lo : Int
  hi : Int

ts_interface IntRange

private ts_def clamp53 (n : Int) : Int := max (-INT_LIMIT) (min INT_LIMIT n)

private ts_def stepRange (x : IntRange) (d : Int) : Option IntRange :=
  if clampedRange x.lo x.hi then
    some (IntRange.mk (clamp53 (x.lo + d)) (clamp53 (x.hi + d)))
  else none

/-- F_SAT53 applies only to addition with a unit operand or subtraction of a unit. -/
ts_def saturatedRange (sub : Nat) (x y : IntRange) : Option IntRange :=
  if sub == BOP_ADD && unitStep y.lo y.hi then stepRange x y.lo
  else if sub == BOP_ADD && unitStep x.lo x.hi then stepRange y x.lo
  else if sub == BOP_SUB && unitStep y.lo y.hi then stepRange x (-y.lo)
  else none

/-- Signed i64 operation followed by llvm.smin.i64 and llvm.smax.i64. -/
def sat64 (z : Int) : Int :=
  max (-INT_LIMIT) (min INT_LIMIT (BitVec.ofInt 64 z).toInt)

theorem clampedRange_step {lo hi a d : Int} (ok : clampedRange lo hi = true)
    (ha : lo ≤ a ∧ a ≤ hi) (hd : d = 1 ∨ d = -1) :
    roundedInt (a+d) = sat64 (a+d) ∧
    clamp53 (roundedInt (lo+d)) = clamp53 (lo+d) ∧
    clamp53 (roundedInt (hi+d)) = clamp53 (hi+d) ∧
    clamp53 (lo+d) ≤ roundedInt (a+d) ∧ roundedInt (a+d) ≤ clamp53 (hi+d) := by
  have bounds := clampedRange_bounds ok ha.1 ha.2
  have left := clampedRange_bounds ok (Int.le_refl lo) (by omega)
  have right := clampedRange_bounds ok (by omega) (Int.le_refl hi)
  unfold sat64 clamp53 INT_LIMIT
  rw [BitVec.toInt_ofInt_eq_self (by decide) (by omega) (by omega),
    satStep a d bounds hd, satStep lo d left hd, satStep hi d right hd]
  omega

private theorem stepRange_sound {x r : IntRange} {a d : Int}
    (h : stepRange x d = some r) (ha : x.lo ≤ a ∧ a ≤ x.hi) (hd : d = 1 ∨ d = -1) :
    roundedInt (a+d) = sat64 (a+d) ∧ r.lo ≤ roundedInt (a+d) ∧ roundedInt (a+d) ≤ r.hi := by
  unfold stepRange at h
  split at h
  next ok =>
    cases h
    have t := clampedRange_step ok ha hd
    exact ⟨t.1, t.2.2.2⟩
  contradiction

theorem saturatedRange_sound {sub x y r a b} (h : saturatedRange sub x y = some r)
    (ha : x.lo ≤ a ∧ a ≤ x.hi) (hb : y.lo ≤ b ∧ b ≤ y.hi) :
    (sub = BOP_ADD ∨ sub = BOP_SUB) ∧
    let z := if sub = BOP_ADD then a+b else a-b
    roundedInt z = sat64 z ∧ r.lo ≤ roundedInt z ∧ roundedInt z ≤ r.hi := by
  simp only [saturatedRange, Bool.and_eq_true, beq_iff_eq, unitStep, Bool.or_eq_true] at h
  split at h
  next t =>
    rw [t.1, show b = y.lo by omega]
    exact ⟨.inl rfl, stepRange_sound h ha t.2.2⟩
  split at h
  next t =>
    rw [t.1, show a = x.lo by omega, Int.add_comm x.lo b]
    exact ⟨.inl rfl, stepRange_sound h hb t.2.2⟩
  split at h
  next t =>
    rw [t.1, show b = y.lo by omega, Int.sub_eq_add_neg]
    exact ⟨.inr rfl, stepRange_sound h ha (by omega)⟩
  contradiction

private ts_def I32_MIN : Int := -2147483648
private ts_def I32_MAX : Int := 2147483647
private ts_def U32_MAX : Int := 4294967295

private ts_def I32_RANGE : IntRange := IntRange.mk I32_MIN I32_MAX
private ts_def U32_RANGE : IntRange := IntRange.mk 0 U32_MAX

/-- `range(lo, hi)`: the interval when f64 arithmetic is exact on it, otherwise TOP. -/
private ts_def mkRange (lo hi : Int) : Option IntRange := if exactRange lo hi then some (IntRange.mk lo hi) else none

private ts_def within (r : IntRange) (lo hi : Int) : Bool := lo ≤ r.lo && r.hi ≤ hi

/-- The interval after ToInt32. -/
private ts_def int32Of (a : Option IntRange) : IntRange :=
  match a with
  | some r => if within r I32_MIN I32_MAX then r else I32_RANGE
  | none => I32_RANGE

private ts_def isUint32 (a : Option IntRange) : Bool :=
  match a with
  | some r => within r 0 U32_MAX
  | none => false

/-- The interval after ToUint32. -/
private ts_def uint32Of (a : Option IntRange) : IntRange :=
  match a with
  | some r => if within r 0 U32_MAX then r else U32_RANGE
  | none => U32_RANGE

/-- The value of a one-point interval (a constant shift count). -/
private ts_def constOf (a : Option IntRange) : Option Int :=
  match a with
  | some r => if r.lo == r.hi then some r.lo else none
  | none => none

/-- `⌊x / 2⌋` for `-2^31 ≤ x < 2^32`, with every shifted operand an int32. -/
private ts_def halveU (x : Int) : Int :=
  if x ≤ 2147483647 then x >>> 1 else ((x - 2147483648) >>> 1) + 1073741824

/-- `⌊x / 2^s⌋` for `-2^31 ≤ x < 2^32` and `0 ≤ s ≤ fuel`. -/
private ts_def shiftDown (fuel : Nat) (x s : Int) : Int :=
  match fuel with
  | 0 => x
  | n + 1 => if s ≤ 0 then x else shiftDown n (halveU x) (s - 1)

/-- The least `2^k - 1 ≥ m` (from `mask = 2^j - 1`, at most `fuel` doublings). -/
private ts_def maskCover (fuel : Nat) (mask m : Int) : Int :=
  match fuel with
  | 0 => mask
  | n + 1 => if m ≤ mask then mask else maskCover n (mask * 2 + 1) m

/-- The upper bound of a non-negative int32 interval. -/
private ts_def nonNegCap (a : Option IntRange) : Option Int :=
  match a with
  | some r => if within r 0 I32_MAX then some r.hi else none
  | none => none

private ts_def addRange (a b : Option IntRange) : Option IntRange :=
  match a with
  | none => none
  | some x =>
    match b with
    | none => none
    | some y => mkRange (x.lo + y.lo) (x.hi + y.hi)

private ts_def subRange (a b : Option IntRange) : Option IntRange :=
  match a with
  | none => none
  | some x =>
    match b with
    | none => none
    | some y => mkRange (x.lo - y.hi) (x.hi - y.lo)

private ts_def mulRange (a b : Option IntRange) : Option IntRange :=
  match a with
  | none => none
  | some x =>
    match b with
    | none => none
    | some y =>
      if mulMayBeNegZero x.lo x.hi y.lo y.hi then none
      else
        mkRange (min (min (x.lo * y.lo) (x.lo * y.hi)) (min (x.hi * y.lo) (x.hi * y.hi)))
          (max (max (x.lo * y.lo) (x.lo * y.hi)) (max (x.hi * y.lo) (x.hi * y.hi)))

private ts_def modRange (a b : Option IntRange) : Option IntRange :=
  match a with
  | none => none
  | some x =>
    match b with
    | none => none
    | some y => if modAdmits x.lo y.lo then mkRange 0 (min x.hi (y.hi - 1)) else none

/-- `&`: within `[0, cap]` when one side is a non-negative int32. -/
private ts_def andRange (a b : Option IntRange) : Option IntRange :=
  let ca := nonNegCap a
  let cb := nonNegCap b
  match ca with
  | some x =>
    match cb with
    | some y => mkRange 0 (min x y)
    | none => mkRange 0 x
  | none =>
    match cb with
    | some y => mkRange 0 y
    | none => some I32_RANGE

/-- `|` and `^`: two non-negative int32 sides stay below the next power of two. -/
private ts_def orRange (a b : Option IntRange) : Option IntRange :=
  let ca := nonNegCap a
  let cb := nonNegCap b
  match ca with
  | some x =>
    match cb with
    | some y => mkRange 0 (maskCover 32 0 (max x y))
    | none => some I32_RANGE
  | none => some I32_RANGE

private ts_def shrRange (a b : Option IntRange) : Option IntRange :=
  let x := int32Of a
  let count := constOf b
  match count with
  | none => if 0 ≤ x.lo then mkRange 0 x.hi else some I32_RANGE
  | some c =>
    let s := c % 32
    mkRange (shiftDown 32 x.lo s) (shiftDown 32 x.hi s)

private ts_def ushrRange (a b : Option IntRange) : Option IntRange :=
  let x := uint32Of a
  let count := constOf b
  match count with
  | none => if isUint32 a then mkRange 0 x.hi else some U32_RANGE
  | some c =>
    let s := c % 32
    mkRange (shiftDown 32 x.lo s) (shiftDown 32 x.hi s)

private ts_def negRange (a : Option IntRange) : Option IntRange :=
  match a with
  | some x => if negAdmits x.lo x.hi then mkRange (-x.hi) (-x.lo) else none
  | none => none

private ts_def notRange (a : Option IntRange) : Option IntRange :=
  let x := int32Of a
  mkRange (-x.hi - 1) (-x.lo - 1)

/-- The interval of `a sub b` on integer intervals (`none`: TOP). -/
ts_def binopRange (sub : Nat) (a b : Option IntRange) : Option IntRange :=
  if sub == BOP_ADD then addRange a b
  else if sub == BOP_SUB then subRange a b
  else if sub == BOP_MUL then mulRange a b
  else if sub == BOP_MOD then modRange a b
  else if sub == BOP_BIT_AND then andRange a b
  else if sub == BOP_BIT_OR || sub == BOP_BIT_XOR then orRange a b
  else if sub == BOP_SHL then some I32_RANGE
  else if sub == BOP_SHR then shrRange a b
  else if sub == BOP_USHR then ushrRange a b
  else none

/-- The interval of `sub a` (negation, bitwise not; `none`: TOP). -/
ts_def unopRange (sub : Nat) (a : Option IntRange) : Option IntRange :=
  if sub == UOP_NEG then negRange a else if sub == UOP_BIT_NOT then notRange a else none

/-! ### Soundness of the interval transfer against the int and int32 models -/

/-- `x` lies in the fact (TOP holds every integer). -/
def InFact (a : Option IntRange) (x : Int) : Prop := ∀ r, a = some r → r.lo ≤ x ∧ x ≤ r.hi

private theorem mkRange_some {lo hi r} (h : mkRange lo hi = some r) : r = ⟨lo, hi⟩ ∧ exactRange lo hi = true := by
  unfold mkRange at h
  split at h <;> simp_all

private theorem js32_toInt {x : Int} (lo : -2147483648 ≤ x) (hi : x ≤ 2147483647) : (js32 x).toInt = x := by
  simp only [js32, BitVec.toInt_ofInt, Int.bmod]
  split <;> omega

private theorem js32_toNat {x : Int} (lo : 0 ≤ x) (hi : x ≤ 4294967295) : ((js32 x).toNat : Int) = x := by
  simp only [js32, BitVec.toNat_ofInt]
  omega

private theorem toInt_bounds (u : BitVec 32) : -2147483648 ≤ u.toInt ∧ u.toInt ≤ 2147483647 := by
  have := @BitVec.le_two_mul_toInt 32 u
  have := @BitVec.two_mul_toInt_lt 32 u
  omega

private theorem toInt_of_small {u : BitVec 32} (h : u.toNat < 2147483648) : u.toInt = u.toNat := by
  rw [BitVec.toInt_eq_toNat_cond]
  split <;> omega

/-- The int32 a value has after ToInt32 lies in `int32Of` of its fact. -/
private theorem int32Of_mem {a x} (hx : InFact a x) :
    (int32Of a).lo ≤ (js32 x).toInt ∧ (js32 x).toInt ≤ (int32Of a).hi := by
  have b := toInt_bounds (js32 x)
  unfold int32Of
  cases a with
  | none => simp only [I32_RANGE, I32_MIN, I32_MAX]; omega
  | some r =>
    simp only []
    split
    · rename_i w
      simp only [within, I32_MIN, I32_MAX, Bool.and_eq_true, decide_eq_true_eq] at w
      have := hx r rfl
      rw [js32_toInt (by omega) (by omega)]
      omega
    · simp only [I32_RANGE, I32_MIN, I32_MAX]; omega

private theorem uint32Of_mem {a x} (hx : InFact a x) :
    (uint32Of a).lo ≤ ((js32 x).toNat : Int) ∧ ((js32 x).toNat : Int) ≤ (uint32Of a).hi := by
  have b := (js32 x).isLt
  unfold uint32Of
  cases a with
  | none => simp only [U32_RANGE, U32_MAX]; omega
  | some r =>
    simp only []
    split
    · rename_i w
      simp only [within, U32_MAX, Bool.and_eq_true, decide_eq_true_eq] at w
      have := hx r rfl
      rw [js32_toNat (by omega) (by omega)]
      omega
    · simp only [U32_RANGE, U32_MAX]; omega

private theorem halveU_eq {x : Int} (_lo : -2147483648 ≤ x) (_hi : x ≤ 4294967295) : halveU x = x / 2 := by
  unfold halveU
  split
  · rw [Int.shiftRight_eq_div_pow]; rfl
  · rw [Int.shiftRight_eq_div_pow]; simp; omega

private theorem shiftDown_eq (n : Nat) {x s : Int} (lo : -2147483648 ≤ x) (hi : x ≤ 4294967295) (hs : 0 ≤ s)
    (hn : s ≤ n) : shiftDown n x s = x / 2 ^ s.toNat := by
  induction n generalizing x s with
  | zero => simp [shiftDown, show s = 0 by omega]
  | succ n ih =>
    unfold shiftDown
    split
    · simp [show s = 0 by omega]
    · rw [ih (x := halveU x) (s := s - 1) (by rw [halveU_eq lo hi]; omega) (by rw [halveU_eq lo hi]; omega)
        (by omega) (by omega), halveU_eq lo hi, Int.ediv_ediv (by decide)]
      rw [show s.toNat = (s - 1).toNat + 1 by omega, Int.pow_succ, Int.mul_comm]

private theorem maskCover_spec (n j : Nat) (m : Int) (hm : m ≤ 2147483647) (hj : j ≤ 31) (hn : 31 ≤ j + n) :
    ∃ k, k ≤ 31 ∧ maskCover n (2 ^ j - 1) m = 2 ^ k - 1 ∧ m ≤ 2 ^ k - 1 := by
  induction n generalizing j with
  | zero =>
    refine ⟨j, hj, rfl, ?_⟩
    have : j = 31 := by omega
    subst this; omega
  | succ n ih =>
    unfold maskCover
    split
    · exact ⟨j, hj, rfl, by assumption⟩
    · rename_i big
      have hj' : j + 1 ≤ 31 := by
        apply Classical.byContradiction; intro c
        have : j = 31 := by omega
        subst this; omega
      obtain ⟨k, hk, he, hmk⟩ := ih (j + 1) hj' (by omega)
      refine ⟨k, hk, ?_, hmk⟩
      rw [show ((2 : Int) ^ j - 1) * 2 + 1 = 2 ^ (j + 1) - 1 by rw [Int.pow_succ]; omega]
      exact he

/-- `x + y` is exact and inside the result. -/
theorem binopRange_add {a b r x y} (h : binopRange BOP_ADD a b = some r) (hx : InFact a x) (hy : InFact b y) :
    roundedInt (x + y) = x + y ∧ r.lo ≤ x + y ∧ x + y ≤ r.hi := by
  simp only [binopRange, BOP_ADD, beq_self_eq_true, ↓reduceIte, addRange] at h
  cases a with
  | none => simp at h
  | some p =>
    cases b with
    | none => simp at h
    | some q =>
      simp only [] at h
      obtain ⟨rfl, hex⟩ := mkRange_some h
      exact exactRange_add hex (hx p rfl) (hy q rfl)

/-- `x - y` is exact and inside the result. -/
theorem binopRange_sub {a b r x y} (h : binopRange BOP_SUB a b = some r) (hx : InFact a x) (hy : InFact b y) :
    roundedInt (x - y) = x - y ∧ r.lo ≤ x - y ∧ x - y ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, Nat.reduceBEq, beq_self_eq_true, ↓reduceIte, Bool.false_eq_true,
    subRange] at h
  cases a with
  | none => simp at h
  | some p =>
    cases b with
    | none => simp at h
    | some q =>
      simp only [] at h
      obtain ⟨rfl, hex⟩ := mkRange_some h
      exact exactRange_sub hex (hx p rfl) (hy q rfl)

private theorem mul_between {a b c d x y : Int} (hx : a ≤ x ∧ x ≤ b) (hy : c ≤ y ∧ y ≤ d) :
    min (min (a * c) (a * d)) (min (b * c) (b * d)) ≤ x * y ∧
      x * y ≤ max (max (a * c) (a * d)) (max (b * c) (b * d)) := by
  have h1 : (a * y ≤ x * y ∧ x * y ≤ b * y) ∨ (b * y ≤ x * y ∧ x * y ≤ a * y) := by
    rcases Int.le_total 0 y with hy0 | hy0
    · exact .inl ⟨Int.mul_le_mul_of_nonneg_right hx.1 hy0, Int.mul_le_mul_of_nonneg_right hx.2 hy0⟩
    · exact .inr ⟨Int.mul_le_mul_of_nonpos_right hx.2 hy0, Int.mul_le_mul_of_nonpos_right hx.1 hy0⟩
  have h2 : (a * c ≤ a * y ∧ a * y ≤ a * d) ∨ (a * d ≤ a * y ∧ a * y ≤ a * c) := by
    rcases Int.le_total 0 a with h0 | h0
    · exact .inl ⟨Int.mul_le_mul_of_nonneg_left hy.1 h0, Int.mul_le_mul_of_nonneg_left hy.2 h0⟩
    · exact .inr ⟨Int.mul_le_mul_of_nonpos_left h0 hy.2, Int.mul_le_mul_of_nonpos_left h0 hy.1⟩
  have h3 : (b * c ≤ b * y ∧ b * y ≤ b * d) ∨ (b * d ≤ b * y ∧ b * y ≤ b * c) := by
    rcases Int.le_total 0 b with h0 | h0
    · exact .inl ⟨Int.mul_le_mul_of_nonneg_left hy.1 h0, Int.mul_le_mul_of_nonneg_left hy.2 h0⟩
    · exact .inr ⟨Int.mul_le_mul_of_nonpos_left h0 hy.2, Int.mul_le_mul_of_nonpos_left h0 hy.1⟩
  omega

/-- `x * y` is exact, not -0, and inside the result. -/
theorem binopRange_mul {a b r x y} (h : binopRange BOP_MUL a b = some r) (hx : InFact a x) (hy : InFact b y) :
    roundedInt (x * y) = x * y ∧ (x * y = 0 → 0 ≤ x ∧ 0 ≤ y) ∧ r.lo ≤ x * y ∧ x * y ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, Nat.reduceBEq, beq_self_eq_true, ↓reduceIte,
    Bool.false_eq_true, mulRange] at h
  cases a with
  | none => simp at h
  | some p =>
    cases b with
    | none => simp at h
    | some q =>
      simp only [] at h
      split at h
      · simp at h
      · rename_i nz
        obtain ⟨rfl, hex⟩ := mkRange_some h
        have ⟨lo, hi⟩ := mul_between (hx p rfl) (hy q rfl)
        simp only [exactRange, SAFE_INT, Bool.and_eq_true, decide_eq_true_eq] at hex
        have ⟨e, z⟩ := mulMayBeNegZero_sound (Bool.eq_false_iff.mpr nz) (hx p rfl) (hy q rfl) (by omega)
        exact ⟨e, z, lo, hi⟩

/-- `x % y` (non-negative dividend, divisor ≥ 1) is exact and inside the result. -/
theorem binopRange_mod {a b r x y} (h : binopRange BOP_MOD a b = some r) (hx : InFact a x) (hy : InFact b y) :
    roundedInt (x.tmod y) = x % y ∧ r.lo ≤ x % y ∧ x % y ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, Nat.reduceBEq, beq_self_eq_true, ↓reduceIte,
    Bool.false_eq_true, modRange] at h
  cases a with
  | none => simp at h
  | some p =>
    cases b with
    | none => simp at h
    | some q =>
      simp only [] at h
      split at h
      · rename_i adm
        obtain ⟨rfl, hex⟩ := mkRange_some h
        have hxp := hx p rfl
        have hyq := hy q rfl
        simp only [modAdmits, Bool.and_eq_true, decide_eq_true_eq] at adm
        simp only [exactRange, SAFE_INT, Bool.and_eq_true, decide_eq_true_eq] at hex
        have e := modAdmits_sound (by simp [modAdmits]; omega : modAdmits p.lo q.lo = true) hxp.1 hyq.1 (by omega)
        have m0 := Int.emod_nonneg x (b := y) (by omega)
        have m1 := Int.emod_lt_of_pos x (b := y) (by omega)
        have m2 : y * (x / y) + x % y = x := Int.mul_ediv_add_emod x y
        have m3 : 0 ≤ y * (x / y) := Int.mul_nonneg (by omega) (Int.ediv_nonneg (by omega) (by omega))
        refine ⟨e, m0, ?_⟩
        simp only []
        omega
      · simp at h

private theorem nonNegCap_spec {a c x} (h : nonNegCap a = some c) (hx : InFact a x) :
    ((js32 x).toNat : Int) ≤ c ∧ c ≤ 2147483647 := by
  unfold nonNegCap at h
  cases a with
  | none => simp at h
  | some r =>
    simp only [] at h
    split at h
    · rename_i w
      simp only [Option.some.injEq] at h
      subst h
      simp only [within, I32_MAX, Bool.and_eq_true, decide_eq_true_eq] at w
      have := hx r rfl
      rw [js32_toNat (by omega) (by omega)]
      omega
    · simp at h

private theorem i32_range_mem (v : BitVec 32) : I32_RANGE.lo ≤ v.toInt ∧ v.toInt ≤ I32_RANGE.hi := by
  have := toInt_bounds v
  simp only [I32_RANGE, I32_MIN, I32_MAX]
  omega

/-- `x & y` (ToInt32 of both) lies in the result. -/
theorem binopRange_and {a b r x y} (h : binopRange BOP_BIT_AND a b = some r) (hx : InFact a x) (hy : InFact b y) :
    r.lo ≤ (js32 x &&& js32 y).toInt ∧ (js32 x &&& js32 y).toInt ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, BOP_BIT_AND, Nat.reduceBEq, beq_self_eq_true,
    ↓reduceIte, Bool.false_eq_true, andRange] at h
  have and1 : (js32 x &&& js32 y).toNat ≤ (js32 x).toNat := by rw [BitVec.toNat_and]; exact Nat.and_le_left
  have and2 : (js32 x &&& js32 y).toNat ≤ (js32 y).toNat := by rw [BitVec.toNat_and]; exact Nat.and_le_right
  cases hca : nonNegCap a <;> cases hcb : nonNegCap b <;> simp only [hca, hcb] at h
  · cases h; exact i32_range_mem _
  all_goals
    obtain ⟨rfl, -⟩ := mkRange_some h
    first
      | (have := nonNegCap_spec hca hx; have := nonNegCap_spec hcb hy
         rw [toInt_of_small (by omega)]; simp only []; omega)
      | (have := nonNegCap_spec hcb hy; rw [toInt_of_small (by omega)]; simp only []; omega)
      | (have := nonNegCap_spec hca hx; rw [toInt_of_small (by omega)]; simp only []; omega)

private theorem orBound {a b r x y} {v : BitVec 32} (h : orRange a b = some r) (hx : InFact a x) (hy : InFact b y)
    (hv : nonNegCap a ≠ none → nonNegCap b ≠ none → ∀ k, (js32 x).toNat < 2 ^ k → (js32 y).toNat < 2 ^ k →
      v.toNat < 2 ^ k) : r.lo ≤ v.toInt ∧ v.toInt ≤ r.hi := by
  simp only [orRange] at h
  cases hca : nonNegCap a <;> cases hcb : nonNegCap b <;> simp only [hca, hcb] at h
  all_goals try (cases h; exact i32_range_mem _)
  rename_i cx cy
  obtain ⟨rfl, -⟩ := mkRange_some h
  have sx := nonNegCap_spec hca hx
  have sy := nonNegCap_spec hcb hy
  obtain ⟨k, hk, he, hm⟩ := maskCover_spec 32 0 (max cx cy) (by omega) (by omega) (by omega)
  simp only [Int.pow_zero, Int.sub_self] at he
  have pk : ((2 ^ k : Nat) : Int) = (2 : Int) ^ k := by push_cast; rfl
  have k31 : 2 ^ k ≤ 2 ^ 31 := Nat.pow_le_pow_right (by decide) hk
  have lt := hv (by simp [hca]) (by simp [hcb]) k (by omega) (by omega)
  rw [toInt_of_small (by omega)]
  simp only [he]
  omega

/-- `x | y` lies in the result. -/
theorem binopRange_or {a b r x y} (h : binopRange BOP_BIT_OR a b = some r) (hx : InFact a x) (hy : InFact b y) :
    r.lo ≤ (js32 x ||| js32 y).toInt ∧ (js32 x ||| js32 y).toInt ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, Nat.reduceBEq,
    beq_self_eq_true, ↓reduceIte, Bool.false_eq_true, Bool.true_or] at h
  exact orBound h hx hy fun _ _ _ a b => by rw [BitVec.toNat_or]; exact Nat.or_lt_two_pow a b

/-- `x ^ y` lies in the result. -/
theorem binopRange_xor {a b r x y} (h : binopRange BOP_BIT_XOR a b = some r) (hx : InFact a x) (hy : InFact b y) :
    r.lo ≤ (js32 x ^^^ js32 y).toInt ∧ (js32 x ^^^ js32 y).toInt ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, Nat.reduceBEq,
    beq_self_eq_true, ↓reduceIte, Bool.false_eq_true, Bool.or_true] at h
  exact orBound h hx hy fun _ _ _ a b => by rw [BitVec.toNat_xor]; exact Nat.xor_lt_two_pow a b

/-- `x << y` lies in the result (every int32). -/
theorem binopRange_shl {a b r x y} (h : binopRange BOP_SHL a b = some r) :
    r.lo ≤ (js32 x <<< (js32 y &&& 31)).toInt ∧ (js32 x <<< (js32 y &&& 31)).toInt ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_SHL,
    Nat.reduceBEq, beq_self_eq_true, ↓reduceIte, Bool.false_eq_true, Bool.or_false] at h
  cases h
  exact i32_range_mem _

private theorem shiftCount {b c y} (h : constOf b = some c) (hy : InFact b y) :
    y = c ∧ (((js32 y &&& 31).toNat : Nat) : Int) = c % 32 := by
  unfold constOf at h
  cases b with
  | none => simp at h
  | some q =>
    simp only [] at h
    split at h
    · rename_i e
      simp only [Option.some.injEq] at h
      have := hy q rfl
      simp only [beq_iff_eq] at e
      have yc : y = c := by omega
      refine ⟨yc, ?_⟩
      subst yc
      rw [BitVec.toNat_and, show (31 : BitVec 32).toNat = 2 ^ 5 - 1 by rfl, Nat.and_two_pow_sub_one_eq_mod,
        js32, BitVec.toNat_ofInt]
      have nn : 0 ≤ y % 2 ^ 32 % ((2 ^ 32 : Nat) : Int) := Int.emod_nonneg _ (by decide)
      omega
    · simp at h

private theorem int32Of_bounds (a : Option IntRange) :
    -2147483648 ≤ (int32Of a).lo ∧ (int32Of a).hi ≤ 2147483647 := by
  unfold int32Of
  cases a with
  | none => simp only [I32_RANGE, I32_MIN, I32_MAX]; omega
  | some r =>
    simp only []
    split
    · rename_i w
      simp only [within, I32_MIN, I32_MAX, Bool.and_eq_true, decide_eq_true_eq] at w
      omega
    · simp only [I32_RANGE, I32_MIN, I32_MAX]; omega

private theorem uint32Of_bounds (a : Option IntRange) : 0 ≤ (uint32Of a).lo ∧ (uint32Of a).hi ≤ 4294967295 := by
  unfold uint32Of
  cases a with
  | none => simp only [U32_RANGE, U32_MAX]; omega
  | some r =>
    simp only []
    split
    · rename_i w
      simp only [within, U32_MAX, Bool.and_eq_true, decide_eq_true_eq] at w
      omega
    · simp only [U32_RANGE, U32_MAX]; omega

/-- `x >> y` (arithmetic, count mod 32) lies in the result. -/
theorem binopRange_shr {a b r x y} (h : binopRange BOP_SHR a b = some r) (hx : InFact a x) (hy : InFact b y) :
    r.lo ≤ ((js32 x).sshiftRight (js32 y &&& 31).toNat).toInt ∧
      ((js32 x).sshiftRight (js32 y &&& 31).toNat).toInt ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_SHL, BOP_SHR,
    Nat.reduceBEq, beq_self_eq_true, ↓reduceIte, Bool.false_eq_true, Bool.or_false, shrRange] at h
  rw [BitVec.toInt_sshiftRight, Int.shiftRight_eq_div_pow]
  have m := int32Of_mem hx
  have bd := int32Of_bounds a
  have p0 : (0 : Int) < ((2 ^ (js32 y &&& 31).toNat : Nat) : Int) := by
    have := Nat.pow_pos (n := (js32 y &&& 31).toNat) (by decide : 0 < 2); omega
  cases hc : constOf b <;> simp only [hc] at h
  · split at h
    · obtain ⟨rfl, -⟩ := mkRange_some h
      have := Int.ediv_le_self ((2 ^ (js32 y &&& 31).toNat : Nat) : Int) (a := (js32 x).toInt) (by omega)
      have := Int.ediv_nonneg (a := (js32 x).toInt) (b := ((2 ^ (js32 y &&& 31).toNat : Nat) : Int)) (by omega)
        (by omega)
      simp only []
      omega
    · cases h
      have := toInt_bounds (((js32 x).sshiftRight (js32 y &&& 31).toNat))
      rw [BitVec.toInt_sshiftRight, Int.shiftRight_eq_div_pow] at this
      simp only [I32_RANGE, I32_MIN, I32_MAX]
      omega
  · rename_i c
    obtain ⟨-, sc⟩ := shiftCount hc hy
    obtain ⟨rfl, -⟩ := mkRange_some h
    have s0 := Int.emod_nonneg c (b := 32) (by decide)
    have s1 := Int.emod_lt_of_pos c (b := 32) (by decide)
    rw [shiftDown_eq 32 (by omega) (by omega) s0 (by omega), shiftDown_eq 32 (by omega) (by omega) s0 (by omega)]
    have pw : ((2 ^ (js32 y &&& 31).toNat : Nat) : Int) = (2 : Int) ^ (c % 32).toNat := by
      rw [show (c % 32).toNat = (js32 y &&& 31).toNat by omega]; push_cast; rfl
    rw [pw]
    have pp : (0 : Int) < 2 ^ (c % 32).toNat := Int.pow_pos (by decide)
    exact ⟨Int.ediv_le_ediv pp m.1, Int.ediv_le_ediv pp m.2⟩

/-- `x >>> y` (unsigned, count mod 32) lies in the result. -/
theorem binopRange_ushr {a b r x y} (h : binopRange BOP_USHR a b = some r) (hx : InFact a x) (hy : InFact b y) :
    r.lo ≤ ((js32 x >>> (js32 y &&& 31)).toNat : Int) ∧ ((js32 x >>> (js32 y &&& 31)).toNat : Int) ≤ r.hi := by
  simp only [binopRange, BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD, BOP_BIT_AND, BOP_BIT_OR, BOP_BIT_XOR, BOP_SHL, BOP_SHR,
    BOP_USHR, Nat.reduceBEq, beq_self_eq_true, ↓reduceIte, Bool.false_eq_true, Bool.or_false, ushrRange] at h
  rw [BitVec.ushiftRight_eq', BitVec.toNat_ushiftRight, Nat.shiftRight_eq_div_pow, Int.natCast_ediv]
  have m := uint32Of_mem hx
  have bd := uint32Of_bounds a
  have lt := (js32 x).isLt
  have p0 : (0 : Int) < ((2 ^ (js32 y &&& 31).toNat : Nat) : Int) := by
    have := Nat.pow_pos (n := (js32 y &&& 31).toNat) (by decide : 0 < 2); omega
  have d0 := Int.ediv_le_self ((2 ^ (js32 y &&& 31).toNat : Nat) : Int) (a := ((js32 x).toNat : Int)) (by omega)
  have d1 := Int.ediv_nonneg (a := ((js32 x).toNat : Int)) (b := ((2 ^ (js32 y &&& 31).toNat : Nat) : Int))
    (by omega) (by omega)
  cases hc : constOf b <;> simp only [hc] at h
  · split at h
    · rename_i w
      obtain ⟨rfl, -⟩ := mkRange_some h
      simp only []
      omega
    · cases h
      simp only [U32_RANGE, U32_MAX]
      omega
  · rename_i c
    obtain ⟨-, sc⟩ := shiftCount hc hy
    obtain ⟨rfl, -⟩ := mkRange_some h
    have s0 := Int.emod_nonneg c (b := 32) (by decide)
    have s1 := Int.emod_lt_of_pos c (b := 32) (by decide)
    rw [shiftDown_eq 32 (by omega) (by omega) s0 (by omega), shiftDown_eq 32 (by omega) (by omega) s0 (by omega)]
    have pw : ((2 ^ (js32 y &&& 31).toNat : Nat) : Int) = (2 : Int) ^ (c % 32).toNat := by
      rw [show (c % 32).toNat = (js32 y &&& 31).toNat by omega]; push_cast; rfl
    rw [pw]
    have pp : (0 : Int) < 2 ^ (c % 32).toNat := Int.pow_pos (by decide)
    exact ⟨Int.ediv_le_ediv pp m.1, Int.ediv_le_ediv pp m.2⟩

/-- `-x` is exact, not -0, and inside the result. -/
theorem unopRange_neg {a r x} (h : unopRange UOP_NEG a = some r) (hx : InFact a x) :
    roundedInt (-x) = -x ∧ -x ≠ 0 ∧ r.lo ≤ -x ∧ -x ≤ r.hi := by
  simp only [unopRange, UOP_NEG, beq_self_eq_true, ↓reduceIte, negRange] at h
  cases a with
  | none => simp at h
  | some p =>
    simp only [] at h
    split at h
    · rename_i adm
      obtain ⟨rfl, hex⟩ := mkRange_some h
      have hxp := hx p rfl
      simp only [exactRange, SAFE_INT, Bool.and_eq_true, decide_eq_true_eq] at hex
      have ⟨e, z⟩ := negAdmits_sound adm hxp (by omega)
      exact ⟨e, z, by simp only []; omega, by simp only []; omega⟩
    · simp at h

private theorem toInt_not (u : BitVec 32) : (~~~u).toInt = -u.toInt - 1 := by
  rw [BitVec.toInt_eq_toNat_cond, BitVec.toInt_eq_toNat_cond (x := u), BitVec.toNat_not]
  have := u.isLt
  split <;> split <;> omega

/-- `~x` (ToInt32) lies in the result. -/
theorem unopRange_not {a r x} (h : unopRange UOP_BIT_NOT a = some r) (hx : InFact a x) :
    r.lo ≤ (~~~(js32 x)).toInt ∧ (~~~(js32 x)).toInt ≤ r.hi := by
  simp only [unopRange, UOP_NEG, UOP_BIT_NOT, Nat.reduceBEq, beq_self_eq_true, ↓reduceIte, Bool.false_eq_true,
    notRange] at h
  obtain ⟨rfl, -⟩ := mkRange_some h
  have := int32Of_mem hx
  rw [toInt_not]
  simp only []
  omega

ts_const OP_RC_INC : Nat := 47 from "mir/ir/ops.ts"
ts_const OP_RC_DEC : Nat := 48 from "mir/ir/ops.ts"

/-- The reference-count effect of one instruction. -/
def rcEffect (op : Nat) (count : Int) : Int :=
  if op == OP_RC_INC then count + 1 else if op == OP_RC_DEC then count - 1 else count

/-- `rc.inc v` immediately followed by `rc.dec` of the same value cancels (the pass checks the operand). -/
ts_def rcPairCancels (first second : Nat) : Bool :=
  first == OP_RC_INC && second == OP_RC_DEC

-- Integer effect only. Preserving ZCT membership also requires an already
-- registered object or a nonzero count, the same SSA value and no observer.
theorem rcPairCancels_sound {first second} (h : rcPairCancels first second = true) (count : Int) :
    rcEffect second (rcEffect first count) = count := by
  simp only [rcPairCancels, Bool.and_eq_true, beq_iff_eq] at h
  obtain ⟨rfl, rfl⟩ := h
  simp [rcEffect, OP_RC_INC, OP_RC_DEC]

end LithFormal.EngineValueOpt
