import LithFormal.EngineGc.Transitions

namespace LithFormal.EngineGc
open LithFormal.EmitRs

-- Resolve via allocator metadata *before* looking at the header. The address
-- is the canonical block base (for roots, after interior/owner resolution).
-- A queued ticket also needs an allocation identity, not just page identity.
rs_struct Ticket (base : USize, generation : UInt64)
rs_struct Allocation (base : USize, generation : UInt64, occupied : Bool, managed : Bool)
rs_def valid_candidate (ticket : Ticket) (current : Allocation) : Bool :=
  if current.occupied then if current.managed then
    if ticket.base = current.base then
      if ticket.generation = current.generation then true else false
    else false
  else false else false

def CandidateValid (t : Ticket) (a : Allocation) : Prop :=
  a.occupied ∧ a.managed ∧ t.base = a.base ∧ t.generation = a.generation

theorem candidate_exact (t : Ticket) (a : Allocation) :
    valid_candidate t a ↔ CandidateValid t a := by
  simp [valid_candidate, CandidateValid]

rs_struct Header (is_static : Bool, rc : UInt64, in_zct : Bool)
-- keep means append to the protected list. Only the shell commit may set
-- in_zct again, after the last old ticket has been examined.
rs_struct Cascade (next : Header, enqueue : Bool, keep : Bool)
rs_def step_cascade_child (h : Header) (rooted : Bool) : Cascade :=
  if h.is_static then ⟨h, false, false⟩ else
  if h.rc = 0 then ⟨h, false, false⟩ else
  let zero := if h.rc = 1 then true else false
  ⟨⟨false, saturatingSub h.rc 1, if zero then false else h.in_zct⟩,
   if rooted then false else zero, if rooted then zero else false⟩

rs_def step_zct_sweep (h : Header) (rooted : Bool) : Cascade :=
  if h.is_static then ⟨h, false, false⟩ else
  if h.in_zct then
    let cleared := Header.mk false h.rc false
    if h.rc = 0 then
      if rooted then ⟨cleared, false, true⟩ else ⟨cleared, true, false⟩
    else ⟨cleared, false, false⟩
  else ⟨h, false, false⟩

def HeaderTransitionValid (h : Header) (c : Cascade) : Prop :=
  (h.is_static = true → c.next = h ∧ c.enqueue = false ∧ c.keep = false) ∧
  (c.enqueue = true ∨ c.keep = true →
    c.next.in_zct = false ∧ c.next.rc = 0 ∧ c.enqueue ≠ c.keep)

theorem static_header_immutable (h : Header) (p : Bool) :
    HeaderTransitionValid h (step_cascade_child h p) ∧
    HeaderTransitionValid h (step_zct_sweep h p) := by
  have sub : saturatingSub (1 : UInt64) 1 = 0 := by decide
  constructor
  · unfold HeaderTransitionValid step_cascade_child
    cases p <;> split <;> simp_all <;> split <;> simp_all
  · obtain ⟨s,r,z⟩ := h
    cases s <;> cases z <;> cases p <;> by_cases e : r = 0 <;>
      simp [step_zct_sweep, HeaderTransitionValid, e]

theorem sweep_once (h : Header) (p : Bool) :
    let c := step_zct_sweep h p
    step_zct_sweep c.next p = ⟨c.next, false, false⟩ := by
  obtain ⟨s,r,z⟩ := h
  cases s <;> cases z <;> cases p <;> by_cases e : r = 0 <;>
    simp [step_zct_sweep, e]

theorem cascade_invalidates_stale_zct_and_no_dup_work (h : Header) (p : Bool)
    (hs : h.is_static = false) (hr : h.rc = 1) :
    let c := step_cascade_child h p
    c.enqueue = !p ∧ c.keep = p ∧ c.next.in_zct = false ∧
    step_cascade_child c.next p = ⟨c.next, false, false⟩ ∧
    step_zct_sweep c.next p = ⟨c.next, false, false⟩ := by
  cases h
  cases p <;> simp_all [step_cascade_child, step_zct_sweep, show saturatingSub (1 : UInt64) 1 = 0 by decide]

rs_def initial_root (ext saved : UInt64) (stack zct : Bool) : Bool :=
  if ext = 0 then (if zct then true else if saved = 0 then stack else false) else true

def RootSeed (ext saved : UInt64) (stack zct : Bool) : Prop :=
  ext ≠ 0 ∨ zct ∨ (stack ∧ saved = 0)

theorem root_exact (ext saved : UInt64) (stack zct : Bool) :
    initial_root ext saved stack zct ↔ RootSeed ext saved stack zct := by
  unfold initial_root RootSeed
  split <;> simp_all <;> grind

end LithFormal.EngineGc
