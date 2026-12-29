import LithFormal.EngineGc.Transitions

/-! A node includes the permanent sentinel (when used it belongs to roots).
The relations below keep edge identities and multiplicities. A dequeue inspects only
that node's CSR row, registry list and weak watches. Order among pending nodes is
immaterial, so the simulation covers FIFO and LIFO with the same proof. -/
namespace LithFormal.EngineGc

variable {n : Nat}

structure FinEntry (n : Nat) where
  reg : Fin n
  target : Fin n
  held : Fin n
  pending : Bool

structure Watch (n : Nat) where
  table : Fin n
  key : Fin n
  value : Fin n

structure TraceGraph (n : Nat) where
  strong : List (Fin n × Fin n)
  fin : List (FinEntry n)
  weak : List (Watch n)

abbrev Marks (n : Nat) := Fin n → Prop

/-- Mathematical Φ, independent of the executable activation tests. -/
def phi (g : TraceGraph n) (roots live : Marks n) (v : Fin n) : Prop :=
  roots v ∨ live v ∨
  (∃ u, (u, v) ∈ g.strong ∧ live u) ∨
  (∃ f ∈ g.fin, f.held = v ∧ live f.reg) ∨
  (∃ w ∈ g.weak, w.value = v ∧ live w.table ∧ live w.key)

def ReachableClosure (g : TraceGraph n) (roots live : Marks n) : Prop :=
  (∀ v, phi g roots live v ↔ live v) ∧
  ∀ k : Marks n, (∀ v, phi g roots k v → k v) → ∀ v, live v → k v

open Classical in
def visit (g : TraceGraph n) (roots live : Marks n) (u v : Fin n) : Prop :=
  roots v ∨ live v ∨ (u, v) ∈ g.strong ∨
  (∃ f ∈ g.fin, f.held = v ∧
    held_enabled (u == f.reg) (decide (live f.target)) f.pending) ∨
  (∃ w ∈ g.weak, w.value = v ∧ (u = w.table ∨ u = w.key) ∧
    weak_enabled (decide (live w.table)) (decide (live w.key)))

/-- The pending queue is the set difference live \ processed, with one ticket per
first discovery. processed is a reverse dequeue trace. -/
inductive Scan (g : TraceGraph n) : Marks n → List (Fin n) → Marks n → Prop
  | start {roots} : Scan g roots [] roots
  | seed {roots done live} (extra : Marks n) : Scan g roots done live →
      Scan g (fun v => roots v ∨ extra v) done (fun v => live v ∨ extra v)
  | pop {roots done live u} : Scan g roots done live → live u → u ∉ done →
      Scan g roots (u :: done) (visit g roots live u)

variable {g : TraceGraph n} {roots live : Marks n} {done : List (Fin n)}

private theorem Scan.sound (s : Scan g roots done live) (k : Marks n)
    (closed : ∀ v, phi g roots k v → k v) : ∀ v, live v → k v := by
  induction s with
  | @seed roots d l extra _ ih =>
    have old : ∀ v, phi g roots k v → k v := by
      intro v h
      apply closed
      rcases h with h | h
      · exact .inl (.inl h)
      · exact .inr h
    exact fun v h => h.elim (ih old v) (fun e => closed v (.inl (.inr e)))
  | start => exact fun v h => closed v (.inl h)
  | @pop roots d l u _ marked _ ih =>
    specialize ih closed
    intro v hv
    apply closed
    simp only [visit, held_enabled, beq_iff_eq, weak_enabled_eq, Bool.and_eq_true,
      decide_eq_true_eq] at hv
    rcases hv with h | h | h | ⟨f, hf, eq, rfl⟩ | ⟨w, hw, eq, _, a, b⟩
    · exact .inl h
    · exact .inr (.inl (ih v h))
    · exact .inr (.inr (.inl ⟨u, h, ih u marked⟩))
    · exact .inr (.inr (.inr (.inl ⟨f, hf, eq, ih _ marked⟩)))
    · exact .inr (.inr (.inr (.inr ⟨w, hw, eq, ih _ a, ih _ b⟩)))

/-- Both watches must have been processed for the inductive guarantee. The later
pop always sees the earlier endpoint marked, even for a self-pair. -/
private theorem Scan.covered (s : Scan g roots done live) :
    (∀ v ∈ done, live v) ∧ ∀ v, phi g roots (· ∈ done) v → live v := by
  induction s with
  | start => simp [phi]
  | seed extra _ ih =>
    refine ⟨fun v h => .inl (ih.1 v h), ?_⟩
    intro v hv
    rcases hv with (h | e) | h
    · exact .inl (ih.2 v (.inl h))
    · exact .inr e
    · exact .inl (ih.2 v (.inr h))
  | @pop roots d l u _ marked _ ih =>
    have old : ∀ v, l v → visit g roots l u v := fun _ h => .inr (.inl h)
    have already : ∀ v, phi g roots (· ∈ d) v → visit g roots l u v :=
      fun v h => old v (ih.2 v h)
    have known : ∀ x ∈ u :: d, l x := by
      intro x hx
      rcases List.mem_cons.mp hx with rfl | h
      · exact marked
      · exact ih.1 x h
    refine ⟨fun v h => old v (known v h), ?_⟩
    intro v hv
    rcases hv with h | h | ⟨x, hx, m⟩ | ⟨f, hf, eq, m⟩ | ⟨w, hw, eq, a, b⟩
    · exact .inl h
    · exact old v (known v h)
    · rcases List.mem_cons.mp m with rfl | e
      · exact .inr (.inr (.inl hx))
      · exact already v (.inr (.inr (.inl ⟨x, hx, e⟩)))
    · rcases List.mem_cons.mp m with e | e
      · exact .inr (.inr (.inr (.inl ⟨f, hf, eq, by simp [held_enabled, e]⟩)))
      · exact already v (.inr (.inr (.inr (.inl ⟨f, hf, eq, e⟩))))
    · by_cases incident : u = w.table ∨ u = w.key
      · exact .inr (.inr (.inr (.inr ⟨w, hw, eq, incident, by
          simp [weak_enabled, known _ a, known _ b]⟩)))
      · have earlier : w.table ∈ d ∧ w.key ∈ d := by
          simp only [List.mem_cons] at a b
          grind
        exact already v (.inr (.inr (.inr (.inr ⟨w, hw, eq, earlier⟩))))

theorem lfp_sound_and_complete (s : Scan g roots done live) (empty : ∀ v, live v → v ∈ done) :
    ReachableClosure g roots live := by
  refine ⟨fun v => ⟨fun h => s.covered.2 v ?_, fun h => .inr (.inl h)⟩, s.sound⟩
  rcases h with h | h | ⟨x, hx, m⟩ | ⟨f, hf, eq, m⟩ | ⟨w, hw, eq, a, b⟩
  · exact .inl h
  · exact .inr (.inl (empty v h))
  · exact .inr (.inr (.inl ⟨x, hx, empty x m⟩))
  · exact .inr (.inr (.inr (.inl ⟨f, hf, eq, empty _ m⟩)))
  · exact .inr (.inr (.inr (.inr ⟨w, hw, eq, empty _ a, empty _ b⟩)))

private theorem Scan.unique (s : Scan g roots done live) : done.Nodup := by
  induction s with
  | start => exact List.nodup_nil
  | seed _ _ ih => exact ih
  | pop _ _ h ih => exact List.nodup_cons.mpr ⟨h, ih⟩

private theorem trace_bound (xs : List (Fin n)) (h : xs.Nodup) : xs.length ≤ n := by
  suffices ∀ ys : List (Fin n), xs ⊆ ys → xs.length ≤ ys.length by
    simpa using this (List.finRange n) (fun v _ =>
      List.mem_iff_getElem.mpr ⟨v.val, by simp, by simp⟩)
  induction xs with
  | nil => simp
  | cons x xs ih =>
    intro ys sub
    have hx : x ∈ ys := sub List.mem_cons_self
    obtain ⟨fresh, nodup⟩ := List.nodup_cons.mp h
    have smaller : xs ⊆ ys.erase x := by
      intro y hy
      have ne : y ≠ x := by rintro rfl; contradiction
      exact (List.mem_erase_of_ne ne).mpr (sub (List.mem_cons_of_mem _ hy))
    have b := ih nodup _ smaller
    rw [List.length_erase_of_mem hx] at b
    have pos := List.length_pos_of_mem hx
    simp only [List.length_cons]
    omega

/-- A nonempty queue always admits another pop. The bound makes this constructive
at the trace level, with no assumption of eventual quiescence or acyclicity. -/
theorem Scan.drain {done live} (s : Scan g roots done live) :
    ∃ d l, Scan g roots d l ∧ (∀ v, l v → v ∈ d) := by
  by_cases empty : ∀ v, live v → v ∈ done
  · exact ⟨done, live, s, empty⟩
  · simp only [Classical.not_forall] at empty
    obtain ⟨u, h, fresh⟩ := empty
    exact (s.pop h fresh).drain
termination_by n - done.length
decreasing_by
  have bound := trace_bound _ (s.pop h fresh).unique
  simp only [List.length_cons] at *
  omega

/-- Sum actual list visits by edge identity, preserving duplicate slots. -/
private def visits (d : List (Fin n)) (g : TraceGraph n) : Nat :=
  d.length + (g.strong.map (fun e => d.count e.1)).sum +
    (g.fin.map (fun f => d.count f.reg)).sum +
    (g.weak.map (fun w => d.count w.table + d.count w.key)).sum

private theorem charge_bound {α : Type} (xs : List α) (f : α → Nat) (k : Nat)
    (h : ∀ a, f a ≤ k) : (xs.map f).sum ≤ xs.length * k := by
  induction xs with
  | nil => simp
  | cons a xs ih =>
    simp only [List.map_cons, List.sum_cons, List.length_cons, Nat.succ_mul]
    have := h a
    omega

theorem worklist_linear (s : Scan g roots done live) :
    done.Nodup ∧ visits done g ≤ n + g.strong.length + g.fin.length + 2 * g.weak.length := by
  have one : ∀ x, done.count x ≤ 1 := fun _ => by rw [s.unique.count]; split <;> decide
  have a := charge_bound g.strong (fun e => done.count e.1) 1 (fun e => one e.1)
  have b := charge_bound g.fin (fun f => done.count f.reg) 1 (fun f => one f.reg)
  have c := charge_bound g.weak (fun w => done.count w.table + done.count w.key) 2
    (fun w => Nat.add_le_add (one w.table) (one w.key))
  have d := trace_bound done s.unique
  refine ⟨s.unique, ?_⟩
  unfold visits
  omega

def initialRoots (ext saved : Fin n → Nat) (stack zct : Marks n) : Marks n :=
  fun v => ext v > 0 ∨ (stack v ∧ saved v = 0) ∨ zct v

def owedIdleCycle (stack first : Marks n) : Prop := ∃ v, stack v ∧ ¬first v

/-- Resume without resetting the worklist. The second phase only needs stack
roots missing from the first closure. Every such node has nonzero saved count. -/
theorem two_phase_exact (g : TraceGraph n) (ext saved : Fin n → Nat) (stack zct : Marks n) :
    let r := initialRoots ext saved stack zct
    ∃ first final trace,
      ReachableClosure g r first ∧
      (owedIdleCycle stack first → ∃ v, stack v ∧ ¬first v ∧ saved v ≠ 0) ∧
      Scan g (fun v => r v ∨ (stack v ∧ ¬first v)) trace final ∧
      ReachableClosure g (fun v => r v ∨ stack v) final := by
  intro r
  obtain ⟨d, first, s, e⟩ := (Scan.start (g := g) (roots := r)).drain
  have c := lfp_sound_and_complete s e
  obtain ⟨trace, final, t, q⟩ := (s.seed (fun v => stack v ∧ ¬first v)).drain
  have f := lfp_sound_and_complete t q
  refine ⟨first, final, trace, c, ?_, t, ?_⟩
  · rintro ⟨v, a, b⟩
    exact ⟨v, a, b, fun z => b ((c.1 v).mp (.inl (.inr (.inl ⟨a, z⟩))))⟩
  · have included : ∀ v, first v → final v := by
      apply c.2 final
      intro v h
      apply (f.1 v).mp
      rcases h with h | h
      · exact .inl (.inl h)
      · exact .inr h
    refine ⟨fun v => ⟨?_, fun h => .inr (.inl h)⟩, ?_⟩
    · rintro ((h | h) | h)
      · exact (f.1 v).mp (.inl (.inl h))
      · by_cases b : first v
        · exact included v b
        · exact (f.1 v).mp (.inl (.inr ⟨h, b⟩))
      · exact (f.1 v).mp (.inr h)
    · intro k closed
      apply f.2 k
      intro v h
      apply closed
      rcases h with (h | h) | h
      · exact .inl (.inl h)
      · exact .inl (.inr h.1)
      · exact .inr h

/-- Exactly one held reference survives either Keep or Fire. Cancellation
drops that reference, independently of whether the record was pending. -/
def FinalizerOwnership (r t p : Bool) (d : Decision) (owns : Bool) : Prop :=
  Classification r t p d ∧ (owns ↔ d = .Keep ∨ d = .Fire) ∧ (owns ↔ r)

theorem activation_exact (r t p table key : Bool) :
    FinalizerOwnership r t p (classify_finalizer r t p) (held_enabled r t p) ∧
    (weak_enabled table key ↔ table ∧ key) := by
  cases r <;> cases t <;> cases p <;>
    simp [FinalizerOwnership, Classification, classify_finalizer, held_enabled, weak_enabled]

open Classical in
theorem finalizer_param_and_cleanup_preserved (c : ReachableClosure g roots live)
    (f : FinEntry n) (member : f ∈ g.fin)
    (fired : classify_finalizer (decide (live f.reg)) (decide (live f.target)) f.pending = .Fire) :
    live f.reg ∧ ¬live f.target ∧ f.pending = false ∧ live f.held ∧
    (∀ cleanup, (f.reg, cleanup) ∈ g.strong → live cleanup) ∧
    (∀ descendants, ReachableClosure g (· = f.held) descendants → ∀ v, descendants v → live v) := by
  have h := ((classify_exact _ _ _).2.mp fired)
  simp only [decide_eq_true_eq, decide_eq_false_iff_not] at h
  have held : live f.held := (c.1 _).mp (.inr (.inr (.inr (.inl ⟨f, member, rfl, h.1⟩))))
  refine ⟨h.1, h.2.1, h.2.2, held, ?_, ?_⟩
  · exact fun _ edge => (c.1 _).mp (.inr (.inr (.inl ⟨_, edge, h.1⟩)))
  · intro descendants d
    apply d.2 live
    intro v hv
    rcases hv with rfl | h
    · exact held
    · exact (c.1 _).mp (.inr h)

end LithFormal.EngineGc
