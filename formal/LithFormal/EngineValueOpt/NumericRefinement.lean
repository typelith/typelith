import LithFormal.EngineValueOpt.BitAndOptRules

namespace LithFormal.EngineValueOpt

/-- Round an integral magnitude to binary32, then optionally clear the
lowest fraction bit as Val32 does. The unit is one for small integers. -/
def observe32 (boxed : Bool) (n : Nat) : Nat :=
  let u := 2 ^ (n.log2 - 23)
  let q := n / u
  let twice := 2 * (n % u)
  let r := (if twice > u || (twice == u && q % 2 == 1) then q + 1 else q) * u
  if boxed && r ≥ 2^23 then r / (2*u) * (2*u) else r

theorem register32_exact (x : Int) (h : -SAFE_INT32_REG ≤ x ∧ x ≤ SAFE_INT32_REG) :
    observe32 false x.natAbs = x.natAbs := by
  unfold SAFE_INT32_REG at h
  by_cases hz : x.natAbs = 0
  · rw [hz]; decide
  have hl := (Nat.log2_lt hz).mpr (show x.natAbs < 2^24 by omega)
  simp [observe32, show x.natAbs.log2 - 23 = 0 by omega, Nat.mod_one]

theorem boxed32_exact (x : Int) (h : -SAFE_INT32_F32 ≤ x ∧ x ≤ SAFE_INT32_F32) :
    observe32 true x.natAbs = x.natAbs := by
  unfold SAFE_INT32_F32 at h
  have small : x.natAbs < 2^23 := by omega
  have reg := register32_exact x (by unfold SAFE_INT32_REG; omega)
  simp only [observe32, Bool.false_and, Bool.false_eq_true, ↓reduceIte] at reg
  unfold observe32
  dsimp only
  rw [reg]
  simp [Nat.not_le.mpr small]

theorem exactRangeFor_exact {w : Nat} {lo hi x : Int} (h : exactRangeFor w lo hi = true)
    (hl : lo ≤ x) (hh : x ≤ hi) :
    roundedInt x = x ∧ (w = 32 → observe32 true x.natAbs = x.natAbs) := by
  by_cases hw : w = 32
  · simp [exactRangeFor, hw, SAFE_INT32_F32] at h
    exact ⟨safeInt_exact (by unfold SAFE_INT; omega) (by unfold SAFE_INT; omega),
      fun _ => boxed32_exact x (by unfold SAFE_INT32_F32; omega)⟩
  · simp [exactRangeFor, hw] at h
    exact ⟨exactRange_exact h.2 hl hh, fun h' => (hw h').elim⟩


/-- The retained quotient has at least 53 significant bits. Even rounding
down cannot carry an unsafe integral endpoint into the safe interval. -/
theorem roundedMagnitude_large {n : Nat} (h : 2^53 ≤ n) : 2^53 ≤ roundedMagnitude n := by
  have nz : n ≠ 0 := by omega
  have hl := (Nat.le_log2 nz).mpr h
  let u := 2 ^ (n.log2 - 52)
  have hu : 0 < u := Nat.pow_pos (by decide)
  have eq : 2^52 * u = 2^n.log2 := by
    unfold u
    rw [← Nat.pow_add, show 52 + (n.log2 - 52) = n.log2 by omega]
  have hq := (Nat.le_div_iff_mul_le hu).mpr (Nat.le_trans (Nat.le_of_eq eq) (Nat.log2_self_le nz))
  have base := Nat.le_trans (Nat.pow_le_pow_right (by decide : 0 < 2) hl) (Nat.le_of_eq eq.symm)
  unfold roundedMagnitude
  dsimp only
  apply Nat.le_trans base
  apply Nat.mul_le_mul_right
  unfold u at hq
  split <;> omega

theorem safe_rounded_iff (z : Int) :
    (-SAFE_INT ≤ roundedInt z ∧ roundedInt z ≤ SAFE_INT) ↔ -SAFE_INT ≤ z ∧ z ≤ SAFE_INT := by
  by_cases h : -SAFE_INT ≤ z ∧ z ≤ SAFE_INT
  · rw [safeInt_exact h.1 h.2]
  unfold SAFE_INT at *
  have big := roundedMagnitude_large (n := z.natAbs) (by omega)
  unfold roundedInt
  split <;> omega

theorem exactRange_rounded (l h : Int) :
    exactRange (roundedInt l) (roundedInt h) = exactRange l h := by
  by_cases a : -SAFE_INT ≤ l ∧ l ≤ SAFE_INT
  · by_cases b : -SAFE_INT ≤ h ∧ h ≤ SAFE_INT
    · rw [safeInt_exact a.1 a.2, safeInt_exact b.1 b.2]
    have := mt (safe_rounded_iff h).mp b
    apply Bool.eq_iff_iff.mpr; simp only [exactRange, Bool.and_eq_true, decide_eq_true_eq]
    omega
  have := mt (safe_rounded_iff l).mp a
  apply Bool.eq_iff_iff.mpr; simp only [exactRange, Bool.and_eq_true, decide_eq_true_eq]
  omega

/-- Multiplication computes all four products in binary64 *before* min/max. -/
theorem exactRange_corners (a b c d : Int)
    (ok : exactRange (min (min (roundedInt a) (roundedInt b)) (min (roundedInt c) (roundedInt d)))
      (max (max (roundedInt a) (roundedInt b)) (max (roundedInt c) (roundedInt d))) = true) :
    roundedInt a = a ∧ roundedInt b = b ∧ roundedInt c = c ∧ roundedInt d = d := by
  simp only [exactRange, Bool.and_eq_true, decide_eq_true_eq] at ok
  have one (z : Int) (h : -SAFE_INT ≤ roundedInt z ∧ roundedInt z ≤ SAFE_INT) :=
    (safe_rounded_iff z).mp h
  exact ⟨safeInt_exact (one a (by omega)).1 (one a (by omega)).2,
    safeInt_exact (one b (by omega)).1 (one b (by omega)).2,
    safeInt_exact (one c (by omega)).1 (one c (by omega)).2,
    safeInt_exact (one d (by omega)).1 (one d (by omega)).2⟩

/-- Boxed Number observation includes payload canonicalization. Raw equality
would be false for a signaling NaN. -/
theorem zeroIdentity_box {sub negativeZero} (h : zeroIdentity sub negativeZero = true) (x : Word) :
    box (addZero x (if sub == BOP_SUB then !negativeZero else negativeZero)) = box x := by
  cases hx : isNaN x with
  | false => rw [zeroIdentity_sound h x hx]
  | true =>
    have quiet : isNaN (x ||| 0x0008000000000000) = true := by
      have sign : (x ||| 0x0008000000000000).msb = x.msb := by
        rw [BitVec.msb_or, show (0x0008000000000000 : Word).msb = false by decide, Bool.or_false]
      have mono : x.toNat ≤ (x ||| 0x0008000000000000).toNat := by
        rw [BitVec.toNat_or]
        exact Nat.left_le_or
      simp only [isNaN, BitVec.lt_def, Bool.or_eq_true, Bool.and_eq_true, decide_eq_true_eq,
        BitVec.msb_eq_decide] at sign hx ⊢
      have limit : (0x8000000000000000 : Word).toNat = 2^63 := by decide
      rw [Bool.eq_iff_iff, decide_eq_true_eq, decide_eq_true_eq] at sign
      omega
    simp only [box, addZero, canon, hx, quiet, ↓reduceIte]

/-- IEEE binary64 as an unsigned dyadic magnitude and a sign. Subnormals
have no hidden bit and use the same scale as exponent field 1. -/
def exponent (w : Word) := w.toNat / 2^52 % 2048
def significand (w : Word) := w.toNat % 2^52 + if exponent w = 0 then 0 else 2^52
def signedMag (w : Word) (m : Nat) : Int := if w.msb then -(m : Int) else m

def truncNumber (w : Word) : Int :=
  let e := exponent w
  if e = 2047 then 0
  else signedMag w (significand w * 2^(e - 1075) / 2^(1075 - max 1 e))

/-- m5-codegen.toInt32. fcmp uge includes unordered. Only the selected
edge matters. On the huge edge the low word of shl is zero for shifts ≥32. -/
def lower32 (w : Word) : BitVec 32 :=
  if exponent w < 1086 then (BitVec.ofInt 64 (truncNumber w)).setWidth 32
  else
    let shift := exponent w - 1075
    let m := w.toNat % 2^52 + 2^52
    let v := if shift < 32 then BitVec.ofNat 32 (m * 2^(shift % 32)) else 0
    if w.msb then -v else v

private theorem signedLow (s : Bool) (m : Nat) :
    (if s then -BitVec.ofNat 32 m else BitVec.ofNat 32 m) =
    js32 (if s then -(m : Int) else m) := by
  have low (i : Int) : BitVec.ofInt 32 (i % 2^32) = BitVec.ofInt 32 i := by
    apply BitVec.eq_of_toNat_eq
    rw [BitVec.toNat_ofInt, BitVec.toNat_ofInt]
    exact congrArg Int.toNat (Int.emod_emod _ _)
  unfold js32
  rw [low]
  split <;> simp only [BitVec.ofInt_neg, BitVec.ofInt_natCast]

theorem lower32_refines (w : Word) : lower32 w = js32 (truncNumber w) := by
  unfold lower32
  split
  · exact truncToInt32 _
  next large =>
    have nz : exponent w ≠ 0 := by omega
    have scale : 1075 - max 1 (exponent w) = 0 := by omega
    simp only [truncNumber, significand, nz, scale, ↓reduceIte, Nat.pow_zero, Nat.div_one]
    by_cases inf : exponent w = 2047
    · rw [if_pos inf, if_neg (show ¬ exponent w - 1075 < 32 by omega)]
      simp [js32]
    rw [if_neg inf]
    by_cases small : exponent w - 1075 < 32
    · rw [if_pos small, Nat.mod_eq_of_lt small]
      exact signedLow _ _
    rw [if_neg small, signedMag, ← signedLow]
    have dvd := Nat.dvd_mul_left_of_dvd (Nat.pow_dvd_pow 2 (show 32 ≤ exponent w - 1075 by omega))
      (w.toNat % 2^52 + 2^52)
    have zero (n : Nat) (hn : 2^32 ∣ n) : BitVec.ofNat 32 n = 0 := by
      apply BitVec.eq_of_toNat_eq
      exact Nat.mod_eq_zero_of_dvd hn
    rw [zero _ dvd]

/-- On the selected fptosi edge the truncated value actually fits i64. -/
theorem fast32_fits (w : Word) (h : exponent w < 1086) :
    (BitVec.ofInt 64 (truncNumber w)).toInt = truncNumber w := by
  have hm : significand w < 2^53 := by
    unfold significand
    have := Nat.mod_lt w.toNat (by decide : 0 < 2^52)
    split <;> omega
  have he := Nat.pow_le_pow_right (by decide : 0 < 2) (show exponent w - 1075 ≤ 10 by omega)
  have lim := Nat.mul_le_mul_left (significand w) he
  have div := Nat.div_le_self (significand w * 2^(exponent w - 1075)) (2^(1075 - max 1 (exponent w)))
  have nonneg := Int.natCast_nonneg (significand w * 2^(exponent w - 1075) / 2^(1075 - max 1 (exponent w)))
  unfold truncNumber signedMag
  rw [if_neg (show exponent w ≠ 2047 by omega)]
  apply BitVec.toInt_ofInt_eq_self (by decide) <;> split <;> omega

/-- For a finite word with exact magnitude p/q the signed quotient
truncates toward zero, including the subnormal interval and negative zero. -/
theorem finite_truncation (w : Word) (hf : exponent w ≠ 2047) :
    let p := significand w * 2^(exponent w - 1075)
    let q := 2^(1075 - max 1 (exponent w))
    let n := (truncNumber w).natAbs
    n*q ≤ p ∧ p < (n+1)*q ∧ (truncNumber w = signedMag w n) := by
  dsimp only
  have absMag (m : Nat) : (signedMag w m).natAbs = m := by
    unfold signedMag
    split <;> omega
  simp only [truncNumber, hf, ↓reduceIte, absMag]
  exact ⟨Nat.div_mul_le_self _ _, (Nat.div_lt_iff_lt_mul (Nat.pow_pos (by decide))).mp
    (Nat.lt_succ_self _), trivial⟩

theorem nonfinite_zero (w : Word) (h : exponent w = 2047) : lower32 w = 0 := by
  rw [lower32_refines]
  simp only [truncNumber, h, ↓reduceIte]
  decide

/-- Unknown facts admit every binary64 word. A known integer interval must
contain the truncation (sufficient for bitwise operators only). -/
def BitFact (a : Option IntRange) (w : Word) := InFact a (truncNumber w)

theorem unknownBitFact (w : Word) : BitFact none w := by
  intro _ h
  contradiction

theorem number_and {a b r} {x y : Word}
    (h : binopRange BOP_BIT_AND a b = some r) (hx : BitFact a x) (hy : BitFact b y) :
    r.lo ≤ (lower32 x &&& lower32 y).toInt ∧ (lower32 x &&& lower32 y).toInt ≤ r.hi := by
  simp only [lower32_refines]
  exact binopRange_and h hx hy

theorem number_or {a b r} {x y : Word}
    (h : binopRange BOP_BIT_OR a b = some r) (hx : BitFact a x) (hy : BitFact b y) :
    r.lo ≤ (lower32 x ||| lower32 y).toInt ∧ (lower32 x ||| lower32 y).toInt ≤ r.hi := by
  simp only [lower32_refines]
  exact binopRange_or h hx hy

theorem number_xor {a b r} {x y : Word}
    (h : binopRange BOP_BIT_XOR a b = some r) (hx : BitFact a x) (hy : BitFact b y) :
    r.lo ≤ (lower32 x ^^^ lower32 y).toInt ∧ (lower32 x ^^^ lower32 y).toInt ≤ r.hi := by
  simp only [lower32_refines]
  exact binopRange_xor h hx hy

theorem number_shl {a b r} {x y : Word}
    (h : binopRange BOP_SHL a b = some r) :
    r.lo ≤ (lower32 x <<< (lower32 y &&& 31)).toInt ∧ (lower32 x <<< (lower32 y &&& 31)).toInt ≤ r.hi := by
  simp only [lower32_refines]
  exact binopRange_shl (x := truncNumber x) (y := truncNumber y) h

theorem number_shr {a b r} {x y : Word}
    (h : binopRange BOP_SHR a b = some r) (hx : BitFact a x) (hy : BitFact b y) :
    r.lo ≤ ((lower32 x).sshiftRight (lower32 y &&& 31).toNat).toInt ∧ ((lower32 x).sshiftRight (lower32 y &&& 31).toNat).toInt ≤ r.hi := by
  simp only [lower32_refines]
  exact binopRange_shr h hx hy

theorem number_ushr {a b r} {x y : Word}
    (h : binopRange BOP_USHR a b = some r) (hx : BitFact a x) (hy : BitFact b y) :
    r.lo ≤ ((lower32 x >>> (lower32 y &&& 31)).toNat : Int) ∧ ((lower32 x >>> (lower32 y &&& 31)).toNat : Int) ≤ r.hi := by
  simp only [lower32_refines]
  exact binopRange_ushr h hx hy

theorem number_not {a r} {x : Word}
    (h : unopRange UOP_BIT_NOT a = some r) (hx : BitFact a x) :
    r.lo ≤ (~~~(lower32 x)).toInt ∧ (~~~(lower32 x)).toInt ≤ r.hi := by
  simp only [lower32_refines]
  exact unopRange_not h hx

/-- Number arithmetic in the generated transfer rounds before constructing
the range. Equality includes rejection and the actual returned endpoints. -/
def checkedEndpoints (l h : Int) : Option IntRange :=
  if exactRange l h then some ⟨l,h⟩ else none

theorem checkedEndpoints_rounded (l h : Int) :
    checkedEndpoints (roundedInt l) (roundedInt h) = checkedEndpoints l h := by
  unfold checkedEndpoints
  rw [exactRange_rounded]
  split
  next ok =>
    have order : l ≤ h := by
      simp only [exactRange, Bool.and_eq_true, decide_eq_true_eq] at ok
      exact ok.2
    rw [exactRange_exact ok (Int.le_refl l) order, exactRange_exact ok order (Int.le_refl h)]
  rfl

theorem endpoints_add (x y : IntRange) :
    checkedEndpoints (roundedInt (x.lo + y.lo)) (roundedInt (x.hi + y.hi)) =
    binopRange BOP_ADD (some x) (some y) := checkedEndpoints_rounded _ _

theorem endpoints_sub (x y : IntRange) :
    checkedEndpoints (roundedInt (x.lo - y.hi)) (roundedInt (x.hi - y.lo)) =
    binopRange BOP_SUB (some x) (some y) := checkedEndpoints_rounded _ _

def productBounds (a b c d : Int) :=
  checkedEndpoints (min (min a b) (min c d)) (max (max a b) (max c d))

private theorem productBounds_rounded (a b c d : Int) :
    productBounds (roundedInt a) (roundedInt b) (roundedInt c) (roundedInt d) =
    productBounds a b c d := by
  by_cases all : roundedInt a = a ∧ roundedInt b = b ∧ roundedInt c = c ∧ roundedInt d = d
  · rw [all.1, all.2.1, all.2.2.1, all.2.2.2]
  unfold productBounds checkedEndpoints
  rw [if_neg (mt (exactRange_corners a b c d) all)]
  split
  next ok =>
    apply False.elim
    apply all
    exact ⟨exactRange_exact ok (by omega) (by omega), exactRange_exact ok (by omega) (by omega),
      exactRange_exact ok (by omega) (by omega), exactRange_exact ok (by omega) (by omega)⟩
  rfl

theorem endpoints_mul (x y : IntRange) :
    (if mulMayBeNegZero x.lo x.hi y.lo y.hi then none else
      productBounds (roundedInt (x.lo*y.lo)) (roundedInt (x.lo*y.hi))
        (roundedInt (x.hi*y.lo)) (roundedInt (x.hi*y.hi))) =
    binopRange BOP_MUL (some x) (some y) := by
  rw [productBounds_rounded]
  rfl

/-- M5 performs the selected operation on i64 operands before signed min/max. -/
theorem saturated_i64 {sub x y r a b} (h : saturatedRange sub x y = some r)
    (ha : x.lo ≤ a ∧ a ≤ x.hi) (hb : y.lo ≤ b ∧ b ≤ y.hi) :
    let l := BitVec.ofInt 64 a
    let u := BitVec.ofInt 64 b
    let v := if sub = BOP_ADD then l + u else l - u
    max (-INT_LIMIT) (min INT_LIMIT v.toInt) =
      roundedInt (if sub = BOP_ADD then a+b else a-b) := by
  have hs := (saturatedRange_sound h ha hb).2.1
  dsimp only
  rw [hs]
  unfold sat64
  split
  · rw [BitVec.ofInt_add]
  · rw [Int.sub_eq_add_neg, BitVec.ofInt_add, BitVec.ofInt_neg, BitVec.sub_eq_add_neg]

end LithFormal.EngineValueOpt
