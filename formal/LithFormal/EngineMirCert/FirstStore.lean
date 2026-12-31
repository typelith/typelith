import LithFormal.EngineMirCert.StackProjection

/-! The first store into a slot of a new object. The allocator fills a slot with a word that is
not counted, so the store that replaces it has nothing to release, and nothing can have frozen the
object. `field.set` with sub-op 4 claims this. The object has to be made earlier in the same block,
and no row between may use it except to read its fields or to write other ones. The rows of a block
run one after the other, so nothing else can come between: an exception leaves the block, and a
loop that comes back to it makes another object. -/
namespace LithFormal.EngineMirCert
open LithFormal.EmitTs
set_option lith.tsFile "mir/verification/mir-cert-verify.gen.ts"

/-- Row `i` uses `o` other than to read a field, or to write one that is not `name`. An alias could be any value. -/
private ts_def rowTouches (b : CertBody) (fixed : Int → Int) (listed : Int → Bool)
    (kind : Int → Int → Bool) (o name i : Int) : Bool :=
  let op := opOf (instWord b i)
  let apart := op == OP_FIELD_GET || (op == OP_FIELD_SET && extraAt b (instB b i + 1) != name)
  anyBelow (spanOf b i fixed listed) fun p =>
    valueSlot op p fixed kind &&
      (valueKind b (rawSlot b i p) == VK_ALIAS || (rawSlot b i p == o && !(p == 0 && apart)))

/-- Row `j` makes `o`. -/
private ts_def makes (b : CertBody) (o j : Int) : Bool :=
  valueKind b o == VK_INST && valueDef b o == orderAt b j && opOf (instWord b (orderAt b j)) == OP_CLASS_NEW

private ts_def firstStoreOk (b : CertBody) (fixed : Int → Int) (listed : Int → Bool)
    (kind : Int → Int → Bool) (k : Int) : Bool :=
  let o := instA b (orderAt b k)
  let name := extraAt b (instB b (orderAt b k) + 1)
  anyBelow k fun j => makes b o j && blockOf b j == blockOf b k &&
    allBelow (k - 1 - j) fun m =>
      blockOf b (j + 1 + m) == blockOf b k && !rowTouches b fixed listed kind o name (orderAt b (j + 1 + m))

ts_def replayFirst (b : CertBody) (fixed : Int → Int) (listed : Int → Bool) (kind : Int → Int → Bool) : Bool :=
  allBelow b.order.length fun k =>
    !(opOf (instWord b (orderAt b k)) == OP_FIELD_SET && subopOf (instWord b (orderAt b k)) == 4) ||
      firstStoreOk b fixed listed kind k

/-- Position `j` of the block of `k` makes `o`, and no row between the two uses it except to read its
fields or to write fields other than `name`. -/
def Untouched (b : CertBody) (fixed : Int → Int) (listed : Int → Bool) (kind : Int → Int → Bool)
    (k o name : Int) : Prop :=
  ∃ j, 0 ≤ j ∧ j < k ∧ blockOf b j = blockOf b k ∧
    valueKind b o = VK_INST ∧ valueDef b o = orderAt b j ∧ opOf (instWord b (orderAt b j)) = OP_CLASS_NEW ∧
    ∀ q, j < q → q < k → blockOf b q = blockOf b k ∧ rowTouches b fixed listed kind o name (orderAt b q) = false

theorem first_store_untouched {b : CertBody} {fixed : Int → Int} {listed : Int → Bool} {kind : Int → Int → Bool}
    (ok : replayFirst b fixed listed kind = true) (k : Int) (lo : 0 ≤ k) (hi : k < b.order.length)
    (op : opOf (instWord b (orderAt b k)) = OP_FIELD_SET) (mode : subopOf (instWord b (orderAt b k)) = 4) :
    Untouched b fixed listed kind k (instA b (orderAt b k)) (extraAt b (instB b (orderAt b k) + 1)) := by
  have h := allBelow_spec ok k lo hi
  simp only [op, mode, beq_self_eq_true, Bool.and_true, Bool.not_true, Bool.false_or, firstStoreOk] at h
  obtain ⟨j, jl, jh, h⟩ := anyBelow_spec h
  simp only [makes, Bool.and_eq_true, beq_iff_eq] at h
  refine ⟨j, jl, jh, h.1.2, h.1.1.1.1, h.1.1.1.2, h.1.1.2, fun q ql qh => ?_⟩
  have between := allBelow_spec h.2 (q - 1 - j) (by omega) (by omega)
  rw [show j + 1 + (q - 1 - j) = q by omega] at between
  simpa using between

end LithFormal.EngineMirCert
