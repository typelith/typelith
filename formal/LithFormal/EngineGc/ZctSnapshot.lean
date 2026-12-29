import LithFormal.EngineGc.Header

/-! Refinement of the production ZCT checkpoint against the generated kernel steps.

Production (crates/lith-runtime/src/gc/collect.rs `reclaim`, count.rs `sweep`):
1. `mem::replace(&mut heap.gc.zct, spare)` takes the whole queue as a frozen snapshot; registrations made while it is
   consumed go to the fresh queue, never into the snapshot.
2. After a raw free, `retain` rebuilds snapshot tickets using the current block map and rejects free and static
   blocks. No allocation occurs during the checkpoint. The common snapshot generation can therefore be normalized
   to zero. An address alone cannot attest the generation before the checkpoint.
3. Each entry is examined in turn: a cleared `HF_IN_ZCT` is a readable tombstone and is skipped (`continue`), any
   other entry takes the generated `step_zct_sweep`, and a released one runs its cascade before the next entry.

The model below is that loop over an abstract heap (a header and an allocation per address). A cascade frees blocks and
allocates nothing. A child it zeroes loses its registration first (`cascade_invalidates_stale_zct_and_no_dup_work`), but
the weak records of a freed object (weak.rs `on_free`) release their values the ordinary way: a value whose last owner
was such a record is registered anew, in the fresh queue, before the sweep returns (`weak_release_registers`). Only an
object that had an owner can get there. And what has no owner gets none: a cascade frees blocks and releases what
they and their weak records held. It runs no program code, but the Rust `Drop` of a native object, which can copy a
handle it holds; the object of a handle has an owner. `CascadeOk` says exactly that.
The theorems show that the tombstone skip is the kernel step itself (`tombstone_skip_exact`), that every entry still
registered when the sweep reaches it is a valid candidate — `valid_candidate`, the precondition of reading its header as
a live object — however many cascades ran before it (`snapshot_valid_preserved`), and that an address the sweep released
or kept stays without owners and without registration to the end of the snapshot, so that no later entry naming it is
released or kept again (`consumed_keeps_spent`, `consumed_once`). -/
namespace LithFormal.EngineGc

/-- What the sweep reads at one address: the object header and the allocator's view of the block. -/
structure Cell where
  header : Header
  alloc : Allocation

/-- One snapshot entry: the address and the ticket it was registered with. -/
structure ZctEntry where
  addr : Nat
  ticket : Ticket

abbrev ZctHeap := Nat → Cell

/-- count.rs `sweep`: an entry whose registration is clear is skipped, every other entry takes the kernel step. -/
def sweepEntry (h : Header) (rooted : Bool) : Cascade :=
  if h.in_zct then step_zct_sweep h rooted else ⟨h, false, false⟩

/-- Skipping a tombstone is exactly what the generated step does with it. -/
theorem tombstone_skip_exact (h : Header) (rooted : Bool) : sweepEntry h rooted = step_zct_sweep h rooted := by
  obtain ⟨s, r, z⟩ := h
  cases z <;> cases s <;> simp [sweepEntry, step_zct_sweep]

/-- The sweep step never registers an object. -/
theorem sweep_never_registers (h : Header) (rooted : Bool) :
    (sweepEntry h rooted).next.in_zct = true → h.in_zct = true := by
  obtain ⟨s, r, z⟩ := h
  cases z <;> cases s <;> cases rooted <;> by_cases e : r = 0 <;> simp [sweepEntry, step_zct_sweep, e]

/-- The sweep step never changes a count. -/
theorem sweep_keeps_count (h : Header) (rooted : Bool) : (sweepEntry h rooted).next.rc = h.rc := by
  obtain ⟨s, r, z⟩ := h
  cases z <;> cases s <;> cases rooted <;> by_cases e : r = 0 <;> simp [sweepEntry, step_zct_sweep, e]

/-- A cascade step never registers an object either (it can only clear the registration of a child it zeroes). -/
theorem cascade_never_registers (h : Header) (rooted : Bool) :
    (step_cascade_child h rooted).next.in_zct = true → h.in_zct = true := by
  unfold step_cascade_child
  split
  · exact id
  · split
    · exact id
    · split <;> simp_all

/-- A cascade as the checkpoint runs it: nothing is allocated, an object without owners gets none, and what is registered
    afterwards is a live block that was registered before or had an owner to lose. -/
def CascadeOk (before after : ZctHeap) : Prop :=
  ∀ q, ((after q).alloc.occupied = true →
      (after q).alloc = (before q).alloc ∧ ((before q).header.rc = 0 → (after q).header.rc = 0)) ∧
    ((after q).header.in_zct = true → (after q).alloc.occupied = true ∧
      ((before q).header.in_zct = true ∨ (before q).header.rc ≠ 0))

/-- One consumed entry: the sweep step on its header (its allocation untouched), then its cascade, if any. -/
def Consumed (heap after : ZctHeap) (e : ZctEntry) (rooted : Bool) : Prop :=
  ∃ mid : ZctHeap, (∀ q, q ≠ e.addr → mid q = heap q) ∧
    mid e.addr = { heap e.addr with header := (sweepEntry (heap e.addr).header rooted).next } ∧
    CascadeOk mid after

/-- The invariant over the unconsumed part of the snapshot: only live blocks are registered, and an entry whose block is
    still live names that very allocation. -/
def SnapshotValid (heap : ZctHeap) (rest : List ZctEntry) : Prop :=
  (∀ q, (heap q).header.in_zct = true → (heap q).alloc.occupied = true) ∧
    ∀ e ∈ rest, (heap e.addr).alloc.occupied = true → CandidateValid e.ticket (heap e.addr).alloc

/-- Consuming an entry allocates nothing: a block that is live afterwards is the one from before. -/
theorem consumed_keeps_alloc {heap after : ZctHeap} {e : ZctEntry} {rooted : Bool}
    (hc : Consumed heap after e rooted) (q : Nat) (live : (after q).alloc.occupied = true) :
    (after q).alloc = (heap q).alloc := by
  obtain ⟨mid, same, own, cascade⟩ := hc
  have midAlloc := ((cascade q).1 live).1
  by_cases hq : q = e.addr
  · subst hq
    rw [own] at midAlloc
    exact midAlloc
  · rw [same q hq] at midAlloc
    exact midAlloc

/-- Consuming an entry gives an object without owners none. -/
theorem consumed_adds_no_owner {heap after : ZctHeap} {e : ZctEntry} {rooted : Bool}
    (hc : Consumed heap after e rooted) (q : Nat) (live : (after q).alloc.occupied = true)
    (zero : (heap q).header.rc = 0) : (after q).header.rc = 0 := by
  obtain ⟨mid, same, own, cascade⟩ := hc
  refine ((cascade q).1 live).2 ?_
  by_cases hq : q = e.addr
  · subst hq
    rw [own]
    exact (sweep_keeps_count _ rooted).trans zero
  · rwa [same q hq]

/-- An address that gains a registration while an entry is consumed had an owner before. -/
theorem consumed_registers_only_owned {heap after : ZctHeap} {e : ZctEntry} {rooted : Bool}
    (hc : Consumed heap after e rooted) (q : Nat) (hreg : (after q).header.in_zct = true) :
    (heap q).header.in_zct = true ∨ (heap q).header.rc ≠ 0 := by
  obtain ⟨mid, same, own, cascade⟩ := hc
  have before := ((cascade q).2 hreg).2
  by_cases hq : q = e.addr
  · subst hq
    rw [own] at before
    exact before.imp (sweep_never_registers _ _) (by rw [sweep_keeps_count]; exact id)
  · rwa [same q hq] at before

/-- `valid_candidate` holds for every entry the sweep finds registered, after any number of cascades: the
    invariant established by the snapshot (and `retain`) is preserved by consuming an entry. -/
theorem snapshot_valid_preserved {heap after : ZctHeap} {e : ZctEntry} {rest : List ZctEntry} {rooted : Bool}
    (hv : SnapshotValid heap (e :: rest)) (hc : Consumed heap after e rooted) : SnapshotValid after rest := by
  constructor
  · obtain ⟨_, _, _, cascade⟩ := hc
    exact fun q hreg => ((cascade q).2 hreg).1
  · intro e' he' live
    have sameAlloc := consumed_keeps_alloc hc e'.addr live
    rw [sameAlloc] at live ⊢
    exact hv.2 e' (List.mem_cons_of_mem e he') live

/-- At a batch boundary the unread suffix is filtered *before* the cleared
    worklist is registered again. A stale ticket for a deferred child therefore
    cannot reappear even when that child is given a fresh ticket immediately.
    Mutator frees after this boundary still require snapshot_retain. -/
theorem resume_batch {heap after next : ZctHeap} {e : ZctEntry}
    {rest fresh : List ZctEntry} {rooted : Bool}
    (hv : SnapshotValid heap (e :: rest)) (hc : Consumed heap after e rooted)
    (same : ∀ q, (next q).alloc = (after q).alloc) (issued : SnapshotValid next fresh) :
    let carry := rest.filter fun t => (after t.addr).header.in_zct
    SnapshotValid next (carry ++ fresh) ∧
      ∀ t ∈ carry, (after t.addr).header.in_zct = true := by
  intro carry
  have registered : ∀ t ∈ carry, (after t.addr).header.in_zct = true :=
    fun _ h => (List.mem_filter.mp h).2
  refine ⟨⟨issued.1, ?_⟩, registered⟩
  intro t ht live
  rcases List.mem_append.mp ht with old | newTicket
  · rw [same] at live ⊢
    exact (snapshot_valid_preserved hv hc).2 t (List.mem_filter.mp old).1 live
  · exact issued.2 t newTicket live

/-- The generated `valid_candidate` accepts every such entry. -/
theorem snapshot_entry_valid {heap : ZctHeap} {e : ZctEntry} {rest : List ZctEntry}
    (hv : SnapshotValid heap (e :: rest)) (hreg : (heap e.addr).header.in_zct = true) :
    valid_candidate e.ticket (heap e.addr).alloc = true :=
  (candidate_exact _ _).mpr (hv.2 e List.mem_cons_self (hv.1 _ hreg))

/-- What the sweep leaves of an object it released or kept: no registration, and no owner while the block is there. -/
def Spent (heap : ZctHeap) (q : Nat) : Prop :=
  (heap q).header.in_zct = false ∧ ((heap q).alloc.occupied = true → (heap q).header.rc = 0)

theorem consumed_spends {heap after : ZctHeap} {e : ZctEntry} {rooted : Bool} (hc : Consumed heap after e rooted)
    (hw : (sweepEntry (heap e.addr).header rooted).enqueue = true ∨ (sweepEntry (heap e.addr).header rooted).keep = true) :
    Spent after e.addr := by
  have valid := (static_header_immutable (heap e.addr).header rooted).2.2 (tombstone_skip_exact _ rooted ▸ hw)
  rw [← tombstone_skip_exact] at valid
  obtain ⟨mid, _, own, cascade⟩ := hc
  have midSpent : (mid e.addr).header.in_zct = false ∧ (mid e.addr).header.rc = 0 := by
    rw [own]
    exact ⟨valid.1, valid.2.1⟩
  constructor
  · cases hreg : (after e.addr).header.in_zct
    · rfl
    · exact absurd ((cascade e.addr).2 hreg).2 (by simp [midSpent])
  · exact fun live => ((cascade e.addr).1 live).2 midSpent.2

/-- Any other entry, consumed with its cascade, leaves a spent object as it is. This is the induction step. -/
theorem consumed_keeps_spent {heap after : ZctHeap} {e : ZctEntry} {rooted : Bool} (hc : Consumed heap after e rooted)
    {q : Nat} (hs : Spent heap q) : Spent after q := by
  have zero : (after q).alloc.occupied = true → (heap q).header.rc = 0 := fun live =>
    hs.2 (consumed_keeps_alloc hc q live ▸ live)
  constructor
  · cases hreg : (after q).header.in_zct
    · rfl
    · have live : (after q).alloc.occupied = true := by
        obtain ⟨_, _, _, cascade⟩ := hc
        exact ((cascade q).2 hreg).1
      rcases consumed_registers_only_owned hc q hreg with registered | owned
      · exact absurd registered (by simp [hs.1])
      · exact absurd (zero live) owned
  · exact fun live => consumed_adds_no_owner hc q live (zero live)

/-- The sweep over consecutive entries, each with whether the stack holds its address. -/
inductive ConsumedAll : ZctHeap → List (ZctEntry × Bool) → ZctHeap → Prop
  | nil (heap : ZctHeap) : ConsumedAll heap [] heap
  | cons {heap next after : ZctHeap} {e : ZctEntry} {rooted : Bool} {rest : List (ZctEntry × Bool)} :
      Consumed heap next e rooted → ConsumedAll next rest after → ConsumedAll heap ((e, rooted) :: rest) after

theorem consumed_all_keeps_spent {heap after : ZctHeap} {entries : List (ZctEntry × Bool)}
    (run : ConsumedAll heap entries after) {q : Nat} (hs : Spent heap q) : Spent after q := by
  induction run with
  | nil => exact hs
  | cons hc _ ih => exact ih (consumed_keeps_spent hc hs)

/-- Once the sweep released or kept an object, no later entry of the snapshot that names it does so again, whatever
    entries and cascades came between. -/
theorem consumed_once {heap next after : ZctHeap} {e again : ZctEntry} {rooted : Bool}
    {between : List (ZctEntry × Bool)} (hc : Consumed heap next e rooted)
    (hw : (sweepEntry (heap e.addr).header rooted).enqueue = true ∨ (sweepEntry (heap e.addr).header rooted).keep = true)
    (run : ConsumedAll next between after) (same : again.addr = e.addr) (rooted' : Bool) :
    (sweepEntry (after again.addr).header rooted').enqueue = false ∧
      (sweepEntry (after again.addr).header rooted').keep = false := by
  have spent := consumed_all_keeps_spent run (consumed_spends hc hw)
  rw [same]
  simp [sweepEntry, spent.1]

/-- The registration `CascadeOk` allows does occur. Address 1 is the value of a weak map (one owner, the record), address 0
    its key, unowned and registered. Sweeping the key frees it, its record releases the value, and the value is registered
    in the middle of the sweep. -/
theorem weak_release_registers : ∃ (heap after : ZctHeap) (e : ZctEntry),
    SnapshotValid heap [e] ∧ Consumed heap after e false ∧
      (heap 1).header.in_zct = false ∧ (after 1).header.in_zct = true := by
  let live : Allocation := ⟨0, 0, true, true⟩
  let gone : Allocation := ⟨0, 0, false, true⟩
  let heap : ZctHeap := fun q =>
    if q = 0 then ⟨⟨false, 0, true⟩, live⟩ else if q = 1 then ⟨⟨false, 1, false⟩, live⟩ else ⟨⟨false, 0, false⟩, gone⟩
  let after : ZctHeap := fun q =>
    if q = 0 then ⟨⟨false, 0, false⟩, gone⟩ else if q = 1 then ⟨⟨false, 0, true⟩, live⟩ else heap q
  let mid : ZctHeap := fun q => if q = 0 then ⟨⟨false, 0, false⟩, live⟩ else heap q
  refine ⟨heap, after, ⟨0, ⟨0, 0⟩⟩, ⟨?_, ?_⟩, ⟨mid, ?_, ?_, ?_⟩, ?_, ?_⟩
  · intro q
    by_cases h0 : q = 0 <;> by_cases h1 : q = 1 <;> simp [heap, live, h0, h1]
  · simp [heap, live, CandidateValid]
  · intro q hq
    simp [mid, hq]
  · simp [mid, heap, sweepEntry, step_zct_sweep]
  · intro q
    by_cases h0 : q = 0 <;> by_cases h1 : q = 1 <;> simp [mid, after, heap, live, gone, h0, h1]
  · simp [heap]
  · simp [after]

end LithFormal.EngineGc

namespace LithFormal.EngineGc

/-- Revalidation at a frozen checkpoint, with the same generation on both sides.
    This equivalence makes no claim about tickets issued before that checkpoint. -/
theorem snapshot_retain (p base : USize) (g : UInt64) (occupied managed : Bool) :
    valid_candidate ⟨p, 0⟩ ⟨base, 0, occupied, managed⟩ = true ↔
      CandidateValid ⟨p, g⟩ ⟨base, g, occupied, managed⟩ := by
  simp [candidate_exact, CandidateValid]

end LithFormal.EngineGc
