import Std

namespace LithFormal.EngineGc

-- `slot` in gc/graph.rs computes the same quotient from the same multiplier. Its Rust test
-- `slot_matches_division_for_every_class` ties the two together, no generated code does.
-- The product fits in a u64. The ceiling error times x is less than one
-- unit of the smallest possible distance to the next quotient.
theorem page_slot_exact (x d : Nat) (hx : x < 4092) (lo : 1 ≤ d) (hi : d ≤ 64) :
    let m := (2^32 + d - 1) / d
    x * m < 2^64 ∧ (if d = 1 then x else x * m / 2^32) = x / d := by
  let m := (2^32 + d - 1) / d
  let q := x / d
  have hm : 2^32 ≤ m * d ∧ m * d < 2^32 + d := by
    have a := Nat.mod_add_div (2^32 + d - 1) d
    have b := Nat.mod_lt (2^32 + d - 1) lo
    unfold m
    rw [Nat.mul_comm _ d]
    omega
  have hq : q * d ≤ x ∧ x < q * d + d := by
    have a := Nat.mod_add_div x d
    have b := Nat.mod_lt x lo
    unfold q
    rw [Nat.mul_comm _ d]
    omega
  have lower : q * 2^32 ≤ x * m := by
    apply Nat.le_of_mul_le_mul_right _ lo
    rw [Nat.mul_right_comm q, Nat.mul_assoc x]
    exact Nat.le_trans (Nat.mul_le_mul_right _ hq.1)
      (Nat.mul_le_mul_left x hm.1)
  have upper : x * m < (q+1) * 2^32 := by
    apply Nat.lt_of_mul_lt_mul_right (a := d)
    rw [Nat.mul_assoc, Nat.mul_right_comm (q+1)]
    have a := Nat.mul_le_mul_left x (Nat.le_of_lt hm.2)
    rw [Nat.mul_add] at a
    have b := Nat.mul_le_mul_right (2^32) hq.2
    have c := Nat.mul_le_mul (Nat.le_of_lt hx) hi
    rw [Nat.add_mul q]
    omega
  have h := Nat.div_le_self x d
  change x * m < _ ∧ _
  change q ≤ x at h
  rw [Nat.add_mul] at upper
  constructor
  · omega
  split
  · subst d; simp
  · change x * m / 2^32 = q
    omega
end LithFormal.EngineGc
