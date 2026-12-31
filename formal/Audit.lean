import LithFormal
import LithFormal.Gen

open LithFormal.Wire


#guard (decodeWords #[0x53505954, 0, 2, 4, 5, 18, 1, 0]).toOption.map
  (·.entries) == some #[⟨5, #[]⟩, ⟨18, #[1, 0]⟩]
#guard (decodeWords #[0x53505954, 1, 0, 0, 2, 3, 0x80a0ed]).toOption.bind
  (·.strings) == some #[ByteArray.empty, ByteArray.mk #[0xed, 0xa0, 0x80]]
#guard (decodeWords #[0x53505954, 0, 1, 2, 21, 2]).isOk == false
#guard (decodeWords #[0x53505954, 0, 1, 1, 27]).isOk == false
#guard (decode (ByteArray.mk #[0x54])).isOk == false

open Lean Elab Command in
/-- Every declaration of every `LithFormal.*` module (theorems, definitions, private ones) may depend only on the
three standard axioms; the walk is over the whole environment, not over a list someone has to keep complete. -/
elab "audit_all_axioms" : command => do
  let env ← getEnv
  let ok : List Name := [``propext, ``Classical.choice, ``Quot.sound]
  let mine (n : Name) : Bool := match env.getModuleIdxFor? n with
    | some i => `LithFormal |>.isPrefixOf env.header.moduleNames[i.toNat]!
    | none => false
  let names := env.constants.map₁.fold (init := #[]) fun acc n ci =>
    if mine n && !n.isInternalDetail && (ci matches .thmInfo _ | .defnInfo _ | .opaqueInfo _) then acc.push n else acc
  let ((), st) := ((names.forM CollectAxioms.collect).run env).run {}
  let bad := st.axioms.filter (!ok.contains ·)
  unless bad.isEmpty do
    let mut offenders : Array Name := #[]
    for n in names do
      if (← liftCoreM (collectAxioms n)).any (!ok.contains ·) then offenders := offenders.push n
    throwError "audit: axioms {bad} used by {offenders.toList.take 20}"
  logInfo s!"dependency audit clean: {names.size} declarations of LithFormal.*, axioms {st.axioms}"

audit_all_axioms

/-! ## Export audit (replaces "no theorem, no export" by name occurrence)

Every exported `ts_def` or `rs_def` needs a theorem of the `safety` list that states something about the export *and* a
specification predicate of its engine: Engine-Types the read-only value semantics (`Spec.Denotes`) or, for the child
walker, renaming every id slot (`TypeEntry.mapIds`), Engine-MirCert the DRC ledger (`SafeRun`) or the representation / type
agreement predicates, Engine-ValueOpt the IEEE / integer models. Each listed theorem must itself mention a specification
predicate, so the list cannot be padded with restatements. There is no exemption list. -/

namespace LithFormal.Audit
open Lean Elab Command LithFormal.EmitTs

partial def occurs (name : Name) : Expr → Bool
  | .const n _ => n == name
  | .app a b => occurs name a || occurs name b
  | .lam _ a b _ | .forallE _ a b _ => occurs name a || occurs name b
  | .letE _ a b c _ => occurs name a || occurs name b || occurs name c
  | .mdata _ a | .proj _ _ a => occurs name a
  | _ => false

-- Only the verdict can discharge the specification. The engine operation itself often occurs in an assumption (e.g. a
-- successful checker call). An assumption stays one below a conjunction, an existential or a `let`: no domain of a `forall`
-- counts, wherever it stands.
partial def concludes (name : Name) : Expr → Bool
  | .const n _ => n == name
  | .app a b => concludes name a || concludes name b
  | .lam _ _ b _ | .forallE _ _ b _ => concludes name b
  | .letE _ _ v b _ => concludes name (b.instantiate1 v)
  | .mdata _ a | .proj _ _ a => concludes name a
  | _ => false

def independent (env : Environment) (model pred : Name) : Bool :=
  model != pred && (env.getModuleIdxFor? model != env.getModuleIdxFor? pred ||
    match env.find? pred with
    | some (.defnInfo d) => !occurs model d.value
    | _ => true)

def contains (s part : String) : Bool := (s.splitOn part).length > 1

/-- Exported functions (the audit skips the EmitTs self-test file). -/
def auditedExports (env : Environment) (extra : Array LithFormal.EmitRs.Export := #[]) : Array (String × Name × String) :=
  let rust := (LithFormal.EmitRs.registeredExports env ++ extra).filterMap fun e =>
    if e.isFunction then some ("rs::" ++ e.decl.toString, e.decl, e.source) else none
  rust ++ (registeredExports env).filterMap fun e => match e.model with
    | some m => if e.file == "selftest.gen.ts" then none else some (e.name, m, e.source)
    | none => none

def theoremType (env : Environment) (n : Name) : Option Expr := match env.find? n with
  | some (.thmInfo info) => some info.type
  | _ => none

/-- The violation of an export without a safety theorem. -/
def classify (env : Environment) (specs : Array (String × Array Name)) (safety : Array Name)
    (name : String) (model : Name) (source : String) : Except String Unit := do
  let preds := match specs.find? (fun (prefix_, _) => contains source prefix_) with
    | some (_, ps) => ps
    | none => #[]
  let safe := safety.any fun t => match theoremType env t with
    | some ty => occurs model ty && preds.any fun p => concludes p ty && independent env model p
    | none => false
  unless safe do throw s!"export {name} ({model}, {source}) has no safety theorem over {preds.toList}"

/-- Every listed safety theorem mentions a specification predicate. -/
def checkSafetyList (env : Environment) (specs : Array (String × Array Name)) (safety : Array Name) :
    Except String Unit := do
  let allSpecs := specs.foldl (fun acc (_, ps) => acc ++ ps) #[]
  let mut bad : Array String := #[]
  for t in safety do
    match theoremType env t with
    | none => bad := bad.push s!"safety entry {t} is not a theorem"
    | some ty => unless allSpecs.any (concludes · ty) do
        bad := bad.push s!"safety theorem {t} mentions no specification predicate in conclusion"
  unless bad.isEmpty do throw ("\n".intercalate bad.toList)

/-- The verdict over every export: their number, or the violations. -/
def check (env : Environment) (specs : Array (String × Array Name)) (safety : Array Name) : Except String Nat := do
  checkSafetyList env specs safety
  let exps := auditedExports env
  let mut bad : Array String := #[]
  for (name, model, source) in exps do
    if let .error msg := classify env specs safety name model source then bad := bad.push msg
  unless bad.isEmpty do throw ("\n".intercalate bad.toList)
  return exps.size

-- Erase source annotations and binder spelling. Keep the elaborated constants,
-- universes, de Bruijn indices, hypotheses, binder modes and entire conclusion.
partial def canonical : Expr → Expr
  | .mdata _ e => canonical e
  | .app f a => .app (canonical f) (canonical a)
  | .lam _ d b bi => .lam .anonymous (canonical d) (canonical b) bi
  | .forallE _ d b bi => .forallE .anonymous (canonical d) (canonical b) bi
  | .letE _ d v b nd => .letE .anonymous (canonical d) (canonical v) (canonical b) nd
  | .proj n i e => .proj n i (canonical e)
  | e => e

-- Walk kernel declarations, including private helpers and the constructor
-- telescopes of inductives (in particular the inherited fields of TableWF).
-- Cache each normalized body once. Proof terms are audited separately.
private def dependencies (env : Environment) (ty : Expr)
    (cache : NameMap (String × Array Name)) :
    NameMap (String × Array Name) × Array String := Id.run do
  let mut cache := cache
  let mut seen : NameSet := {}
  let mut todo := ty.getUsedConstants.toList
  let mut names := #[]
  while !todo.isEmpty do
    let n := todo.head!
    todo := todo.tail!
    if seen.contains n then continue
    seen := seen.insert n
    let some idx := env.getModuleIdxFor? n | continue
    unless (`LithFormal).isPrefixOf env.header.moduleNames[idx.toNat]! do continue
    names := names.push n.toString
    if let some (_, refs) := cache.find? n then
      todo := refs.toList ++ todo
      continue
    let some ci := env.find? n | panic! "missing kernel declaration"
    let mut refs := ci.type.getUsedConstants
    let mut body := reprStr (canonical ci.type)
    match ci with
    | .inductInfo info =>
      refs := refs ++ info.ctors.toArray
      body := body ++ reprStr (info.numParams, info.ctors)
    | .defnInfo info | .opaqueInfo info =>
      refs := refs ++ info.value.getUsedConstants
      body := body ++ reprStr (canonical info.value)
    | _ => pure ()
    cache := cache.insert n (body, refs)
    todo := refs.toList ++ todo
  return (cache, names.qsort (· < ·))

-- The manifest is independent of export classification. Several operations
-- share one export, so every listed proof must match its own reviewed row.
def checkRequired (env : Environment) (names : Array Name) : CommandElabM Unit := do
  let mut records := #[]
  let mut cache := {}
  for n in names do
    let some ty := theoremType env n | throwError "required theorem missing: {n}"
    let deps := (← liftCoreM (collectAxioms n)).map toString |>.qsort (· < ·)
    let (next, refs) := dependencies env ty cache
    cache := next
    records := records.push (toString n, reprStr (canonical ty), refs, deps)
  let bodies := cache.toList.map fun (n, body, _) => (n.toString, body)
  -- One Node invocation, with no argv size limit on large statements.
  let output ← IO.FS.withTempFile fun handle path => do
    handle.putStr (toJson (records, bodies)).compress
    handle.flush
    IO.Process.run { cmd := "node", args := #["-e",
      "const [rows,bodies]=JSON.parse(require('node:fs').readFileSync(process.argv[1]));" ++
      "const sha=s=>require('node:crypto').hash('sha256',s);" ++
      "const hashes=new Map(bodies.map(([n,b])=>[n,sha(b)]));" ++
      "for(const [name,[type,[refs,deps]]] of rows) {" ++
      "const graph=refs.map(n=>[n,hashes.get(n)]);" ++
      "console.log(name,sha(JSON.stringify([type,graph])),'['+deps.join(',')+']')}", path.toString] }
  let rows := (output.trim.splitOn "\n").toArray
  let expected := (← IO.FS.readFile "audit.required").trim.splitOn "\n"
  let actual := (rows.qsort (· < ·)).toList
  unless actual == expected do
    let missing := expected.filter (!actual.contains ·)
    let added := actual.filter (!expected.contains ·)
    throwError "required theorem manifest mismatch (name, statement + definitions SHA-256, exact axioms)\nexpected: {missing}\nactual: {added}"
  logInfo s!"required theorem audit: {rows.size} statements with transitive definitions and exact axioms"

syntax "audit_exports " ("spec " str " [" ident,* "]")* " safety " "[" ident,* "]" " additional " "[" ident,* "]" : command
elab_rules : command
  | `(audit_exports $[spec $prefixes [$preds,*]]* safety [$names:ident,*] additional [$extra:ident,*]) => do
    let resolve := fun (n : Ident) => liftCoreM (realizeGlobalConstNoOverloadWithInfo n)
    let mut specs : Array (String × Array Name) := #[]
    for (p, ps) in prefixes.zip preds do
      specs := specs.push (p.getString, ← ps.getElems.mapM resolve)
    let thms ← names.getElems.mapM resolve
    checkRequired (← getEnv) (thms ++ (← extra.getElems.mapM resolve))
    match check (← getEnv) specs thms with
    | .error msg => throwError msg
    | .ok n => logInfo s!"ts_def + rs_def export audit: {n} exports, each with a safety theorem"

end LithFormal.Audit

open LithFormal.EmitTs LithFormal.EngineTypes LithFormal.EngineMirCert LithFormal.EngineValueOpt

audit_exports
  spec "EngineGc/" [LithFormal.EngineGc.GraphWellFormed, LithFormal.EngineGc.ReachableClosure,
    LithFormal.EngineGc.SurvivorCountsExact, LithFormal.EngineGc.FinalizerOwnership,
    LithFormal.EngineGc.ZctConsistent, LithFormal.EngineGc.HeaderTransitionValid,
    LithFormal.EngineGc.CandidateValid, LithFormal.EngineGc.RootSeed]
  spec "EngineTypes/" [LithFormal.Spec.Denotes, LithFormal.Spec.StepEntry, TypeEntry.mapIds, UnboxInput, CellLayout,
    ClassHolds, RepHolds, RefKindHolds, RowAccepts, NullishCovered, ArraySound, LithFormal.Subtype.Sem.TextCovered, LithFormal.Subtype.Sem.InDomain,
    LithFormal.Wire.Json.Required, LithFormal.Wire.Json.OneStep]
  spec "EngineMirCert/" [LithFormal.Spec.ReturnFits, SafeRun, DebugRootSafe, CoversAfter, ProducedAs, Proves, ReturnGuarded, ResultFits, CalleeProven, StackConfined, StackArg, OnlyRead, ParamKept, StackFramed, StackUncounted, StackSized, BirthPaired,
    FieldWriteSafe, FieldBarrierSafe, StackLayoutSafe, RootQuiet, GcRowSafe, Untouched]
  spec "EngineValueOpt/" [addZero, jsCmp, roundedInt, observe32, rcEffect, js32]
  spec "EngineHotReload/" [LithFormal.EngineHotReload.CrossEpochSafe, LithFormal.EngineHotReload.PreservesSlot, LithFormal.EngineHotReload.AtomicRollback,
    LithFormal.EngineHotReload.slowPath.Related,
    LithFormal.EngineHotReload.slowPath.Safe]
  safety [
    fieldWriteTier_sound, fieldBarrier_sound, stackLayoutPlan_sound, birthQuietAt_sound,
    gcVerify_sound, gcVerify_safe, gcCertFailureWith_ok, structureOk_sound, stack_reinitialized,
    LithFormal.EngineGc.activation_exact,
    LithFormal.EngineGc.lfp_sound_and_complete,
    LithFormal.EngineGc.two_phase_exact,
    LithFormal.EngineGc.survivor_counts_exact,
    LithFormal.EngineGc.trial_deletion_exact,
    LithFormal.EngineGc.survivor_zero_rc_in_zout,
    LithFormal.EngineGc.reconcile_and_requeue,
    LithFormal.EngineGc.solve_exact,
    LithFormal.EngineGc.static_header_immutable,
    LithFormal.EngineGc.candidate_exact,
    LithFormal.EngineGc.root_exact,
    -- Engine-Types: the subtype checker against the read-only value semantics
    LithFormal.Subtype.Sem.replay_denotes_sound,
    LithFormal.Subtype.Sem.checker_denotes_sound, LithFormal.Subtype.Sem.classifyConvert_denotes_sound,
    LithFormal.Subtype.Sem.subtypeStep_sem, LithFormal.Subtype.Sem.checkSubtypeBody_sem,
    LithFormal.Subtype.Sem.checkFinite_sem, LithFormal.Subtype.Sem.checkLiteral_sem,
    LithFormal.Subtype.Sem.stringFitsType_sem, LithFormal.Subtype.Sem.enumMemberFitsType_sem,
    LithFormal.Subtype.Sem.disjointDomain_sem,
    LithFormal.Subtype.Sem.expand_covers,
    LithFormal.Subtype.Sem.denotes_resolvedId,
    LithFormal.Subtype.Sem.denotes_unwrapDelayed, LithFormal.Subtype.Sem.denotes_entryOf,
    -- Engine-Types: the child walker misses no id slot
    typeEntryChildren_complete,
    -- Engine-Types: the recursive guard / representation cores
    guardClassOf_safe, guardRepOf_safe, guardRefKindOf_safe, nullish_covered, array_sound,
    guardAtomsOf_local_complete, guardRestriction_safe, captureAdmission, leafAdmission,
    -- Engine-MirCert: representation / type agreement, stack confinement, and the DRC ledger
    certFailureWith_producer, certFailureWith_debugRoot, certFailureWith_ok, certFailureWith_names_rule,
    returnTypeUnconstrained_fits, rawType_exact, rawType_returnGuarded, summary_onlyRead, storeBarriered_safeRun, initCounted_covers,
    first_store_untouched, firstStore_safeRun,
    birthPaired_covers, birthQuiet_paired, stackUseOk_sound, paramUseOk_sound, stackFrameWords_framed,
    initCounted_safeRun, birthPaired_safeRun, blockCertOk_transfer, birth_cut,
    replay_layout, replay_complete, gc_release_safe,
    -- Engine-ValueOpt: rewrites against the IEEE / integer models
    clampedRange_step, saturatedRange_sound, zeroIdentity_sound, foldCompare_sound, foldStrictEq_sound, register32_exact, boxed32_exact, exactRangeFor_exact, exactRange_exact, exactRange_add,
    exactRange_sub, mulMayBeNegZero_sound, modAdmits_sound, negAdmits_sound, unitStep_sound, rcPairCancels_sound,
    safeInt_exact, intLimit_saturates, strictEqSense_sound, binopRange_add, binopRange_sub, binopRange_mul,
    binopRange_mod, binopRange_and, binopRange_or, binopRange_xor, binopRange_shl, binopRange_shr, binopRange_ushr,
    unopRange_neg, unopRange_not,
    LithFormal.EngineHotReload.checkHotPatch_preserves_cert_and_heap, LithFormal.EngineHotReload.generations_isolate,
    LithFormal.EngineHotReload.planPatchSteps_atomic_rollback,
    LithFormal.EngineHotReload.slowPath.missingFieldSeed_safe,
    LithFormal.EngineHotReload.slowPath.lineage_instanceof_mono,
    LithFormal.EngineHotReload.slowPath.hotFieldAccess_denotes_safe,
    LithFormal.Wire.Json.coarse_iff, LithFormal.Wire.Json.required_of_literal,
    LithFormal.Wire.Json.literals, LithFormal.Wire.Json.keyed]
  additional [
    -- Its only specification predicate is an assumption, so it is locked here and discharges no export.
    LithFormal.EngineGc.finalizer_param_and_cleanup_preserved,
    LithFormal.EngineGc.subtract_internal_exact, LithFormal.EngineGc.validated_count, stackArg_callee,
    LithFormal.Subtype.Sem.areDefinitelyDisjoint_sem, LithFormal.Subtype.Sem.distributeIntersection_sem,
    LithFormal.Subtype.Sem.expandFiniteStrings_sem, LithFormal.Subtype.Sem.expandFiniteStrings_complete,
    LithFormal.Inhabitation.richRows, LithFormal.Inhabitation.derived,
    LithFormal.EngineHotReload.strictRows, LithFormal.EngineHotReload.init_abort_prefix,
    LithFormal.EngineHotReload.slowPath.shared_write,
    LithFormal.EngineGc.page_slot_exact, LithFormal.Abi.dynamicGc_disjoint,
    pending_snapshot,
    LithFormal.EngineGc.cascade_invalidates_stale_zct_and_no_dup_work,
    LithFormal.EngineGc.worklist_linear,
    LithFormal.EngineGc.sweep_once,
    LithFormal.EngineGc.tombstone_skip_exact,
    LithFormal.EngineGc.cascade_never_registers,
    LithFormal.EngineGc.snapshot_valid_preserved,
    LithFormal.EngineGc.snapshot_entry_valid,
    LithFormal.EngineGc.consumed_once, LithFormal.EngineGc.weak_release_registers,
    -- MOD-5 fast paths and the ARM32 projection.
    LithFormal.EngineGc.leaf_excluded_exact,
    LithFormal.EngineGc.resume_batch,
    LithFormal.EngineGc.ownership_partition,
    LithFormal.EngineGc.subtract_weak_exact,
    LithFormal.EngineGc.subtract_all_exact,
    LithFormal.EngineGc.one_pass_residual_exact,
    LithFormal.EngineGc.weak_drop_exact,
    LithFormal.EngineGc.drop_partition,
    LithFormal.Subtype.Sem.rows_acyclic, LithFormal.Subtype.Sem.projectCompose_of_slots,
    guardAdmission, checkedAdmission, machineAdmission, classAdmission, maskAdmission,
    tupleAdmission, intersectionAdmission, unionAdmission, mirAdmission, unboxBits,
    LithFormal.Inhabitation.boxUnknown, LithFormal.Inhabitation.primitiveInterface,
    LithFormal.Inhabitation.structuralInterface, LithFormal.Inhabitation.callable,
    LithFormal.Inhabitation.genericClass, LithFormal.Inhabitation.recursiveObject,
    LithFormal.Inhabitation.acyclic, LithFormal.Inhabitation.agreement,
    signatureChildren_complete, delayedChildren_complete,
    rawInit_not_safe, linearize, quiet_safe, pair_covers, paired_position, safe_endpoint,
    birth_registered, init_length, handler_owned, init_cut, quiet_metadata, compose_cuts, gc_execution_cuts, fieldBarrier_safeRun, replay_exits, replay_lifetime,
    LithFormal.Abi.val32Space_partition, roundedMagnitude_large, safe_rounded_iff, exactRange_rounded, exactRange_corners,
    checkedEndpoints_rounded, endpoints_add, endpoints_sub, endpoints_mul, saturated_i64,
    finite_truncation, nonfinite_zero, lower32_refines, fast32_fits, unknownBitFact, zeroIdentity_box, gvnSignalingWitness,
    number_and, number_or, number_xor, number_shl, number_shr, number_ushr, number_not,
    narrowAdd, narrowSub, narrowMul, narrowMod, narrowNeg, satStep, truncToInt32,
    bitAnd, bitOr, bitXor, bitNot, shiftLeft, shiftRight, unsignedShiftRight,
    gvnLT, gvnLE, gvnGT, gvnGE, gvnEQ, gvnNE,
    blockCertOk_sound, clampedRange_bounds, returnTypeUnconstrained_exact, birthOf_unpaired,
    LithFormal.Abi.headerMask_disjoint,
    LithFormal.Abi.memberFlags_disjoint,
    LithFormal.Abi.valueSpace_partition,
    LithFormal.Abi.generatedType_partition,
    LithFormal.Abi.dstTail_aligned,
    LithFormal.Abi.arm32Layout,
    LithFormal.Abi.arm32TailAlignment,
    LithFormal.Abi.prefixSlots_exact,
    LithFormal.Abi.stdBrands_fit,
    LithFormal.Abi.stdBrands_unique,
    LithFormal.Abi.stdBrandField_disjoint,
    LithFormal.Abi.hotTable_layout, LithFormal.Abi.inspectFrame_layout,
    LithFormal.Abi.runtimeSymbols_layout,
    LithFormal.Abi.isolate_images,
    LithFormal.Abi.hotProtocol_distinct,
    LithFormal.Abi.Boundary.statusOut,
    LithFormal.Abi.Boundary.sharedModes,
    LithFormal.Abi.Boundary.recordOutOnly,
    LithFormal.Abi.Boundary.rootedWords,
    LithFormal.Abi.Boundary.sharedOwnership,
    LithFormal.Abi.Boundary.payloadSafe,
    LithFormal.EngineHotReload.slowPath.lineage_extend,
    LithFormal.EngineHotReload.slowPath.hot_instanceof_refines,
    LithFormal.EngineHotReload.slowPath.release_instanceof,
    LithFormal.EngineHotReload.slowPath.direct_iff,
    LithFormal.EngineHotReload.slowPath.unpatched_prefix_safe,
    LithFormal.EngineHotReload.slowPath.patched_first,
    LithFormal.EngineHotReload.slowPath.read_old,
    LithFormal.EngineHotReload.slowPath.float_widen,
    LithFormal.EngineHotReload.slowPath.slot_lens,
    LithFormal.EngineHotReload.slowPath.ext_lens,
    LithFormal.EngineHotReload.slowPath.required_missing,
    LithFormal.EngineHotReload.slowPath.defaults,
    LithFormal.Subtype.TemplateModel.derivedArray,
    LithFormal.Subtype.TemplateModel.rejectsNonCongruent,
    LithFormal.Subtype.TemplateModel.wellFormed,
    LithFormal.EngineHotReload.typeTables.CrossEpochMetaComplete,
    LithFormal.EngineHotReload.typeTables.dispatch_complete,
    LithFormal.EngineGc.snapshot_retain,
    LithFormal.EngineHotReload.admitted_field_codec,
    LithFormal.EngineHotReload.admitted_strict_mir,
    LithFormal.WriteSafety.slotExtDisjoint,
    -- One world for the whole premise set of the main theorems.
    LithFormal.Premises.applies, LithFormal.Premises.inhabited, LithFormal.Premises.expansionNarrower,
    LithFormal.Premises.matcherVerdicts, LithFormal.Premises.maskModel, LithFormal.Premises.equalityModel,
    -- The decision behind the `compare-typs` oracle.
    isSubDomain_sound]

-- Negative regressions: an export without a safety theorem fails; a safety theorem that names no specification
-- predicate fails.
run_cmd do
  let env ← Lean.getEnv
  let poison : LithFormal.EmitRs.Export :=
    ⟨`unproved, "LithFormal/EngineGc/Test.lean", "pub fn unproved() {}", true, []⟩
  unless (LithFormal.Audit.auditedExports env #[poison]).contains
      ("rs::unproved", poison.decl, poison.source) do throwError "Rust export escaped audit"
  let specs := #[("EngineTypes/", #[``LithFormal.Spec.Denotes])]
  unless (LithFormal.Audit.classify env specs #[] "rs::unproved" poison.decl poison.source) matches .error _ do
    throwError "Rust export without a safety theorem accepted"
  unless (LithFormal.Audit.classify env specs #[``LithFormal.Spec.denotes_proper] "unproved" ``CLS_OTHER
      "LithFormal/EngineTypes/X.lean") matches .error _ do throwError "export without a safety theorem accepted"
  unless (LithFormal.Audit.checkSafetyList env specs #[``LithFormal.EngineValueOpt.foldStrictEq_sound]) matches .error _ do
    throwError "a safety theorem without a specification predicate accepted"
  -- `ReachableClosure` occurs there only as an assumption below a conjunction.
  unless (LithFormal.Audit.checkSafetyList env #[("EngineGc/", #[``LithFormal.EngineGc.ReachableClosure])]
      #[``LithFormal.EngineGc.finalizer_param_and_cleanup_preserved]) matches .error _ do
    throwError "a safety theorem that only assumes its specification predicate accepted"

-- The witness is made of concrete values: no data in it is chosen by an axiom. Proofs may use `Classical.choice`, and an
-- opaque host value (`Float`) stays what it is.
run_cmd do
  let env ← Lean.getEnv
  let mut todo := [``LithFormal.Premises.world, ``LithFormal.Premises.checker, ``LithFormal.Premises.guards,
    ``LithFormal.Premises.rank, ``LithFormal.Premises.readMask, ``LithFormal.Premises.sameValue]
  let mut seen : Lean.NameSet := {}
  while !todo.isEmpty do
    let n := todo.head!
    todo := todo.tail!
    if seen.contains n then continue
    seen := seen.insert n
    if n == ``Classical.choice then throwError "the premise witness is not concrete"
    if let some (.defnInfo d) := env.find? n then todo := d.value.getUsedConstants.toList ++ todo
  unless seen.contains ``LithFormal.Spec.decode do throwError "the walk over the premise witness is cut short"

#guard LithFormal.Gen.tsFiles.all fun (_, body) => (validateExports LithFormal.Gen.registered body).isOk
#guard (validateExports LithFormal.Gen.registered "export function unregistered() {} ").isOk == false
