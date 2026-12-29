import LithFormal

/-! JSON boundary for the differential runner. Keep production data in its
native shape (numeric HIR tags, signed word arrays, absent use columns). -/
open Lean LithFormal LithFormal.EmitTsTests LithFormal.EngineTypes LithFormal.EngineMirCert
  LithFormal.EngineValueOpt LithFormal.Subtype.Sem LithFormal.EngineHotReload

deriving instance FromJson for CertBody
deriving instance ToJson for PatchOp, PatchStep

structure Sample where
  w : Int
  shift : Nat
  xs : List Int
  index : Int
  n : Int
  lo : Int
  hi : Int
  types : Bool
  image : Bool
  deriving FromJson

def probe (s : Sample) : Json :=
  let ns := s.xs.map Int.natAbs
  Json.arr #[toJson (signedProbe s.w s.shift), toJson (byteProbe s.w), toJson (flagProbe s.w),
    toJson (defaultProbe s.xs s.index), toJson (countProbe s.xs s.n), toJson (anyProbe s.xs s.n),
    toJson (allProbe s.xs s.n), toJson (allPositive ns), toJson (findFrom s.index.natAbs ns),
    toJson (exactRange s.lo s.hi), toJson (clampedRange s.lo s.hi),
    toJson (planPatchSteps s.types s.image s.xs)]

def row (j : Json) : Except String TypeEntry := do
  match (← j.getObjValAs? Nat "tag") with
  | 3 => return .null
  | 4 => return .boolean
  | 5 => return .number
  | 7 => return .string
  | 9 => return .unknown
  | 18 => return .array (← j.getObjValAs? Nat "elem") (← j.getObjValAs? Bool "readonly")
  | 21 => return .union (← j.getObjValAs? (List Nat) "members")
  | t => throw s!"unsupported HIR tag {t}"

def context (rows : Array TypeEntry) : Subtype.Ctx :=
  ⟨fun i => if i == 0 then none else rows[i-1]?, none, none, none, none, none⟩

def tableResults (rows : Array TypeEntry) : Json := Id.run do
  let ctx := context rows
  let g : GuardCtx := ⟨fun i => ctx.getType i.toNat, fun _ => none, fun _ => false, fun _ => .plain⟩
  let mut results := #[]
  for h : i in [:rows.size] do
    let id := i+1
    results := results.push (Json.arr #[toJson (typeEntryChildren rows[i]),
      toJson (guardRepOf g id), toJson (guardAdmitsNullish g id), toJson (guardIsArrayLike g id),
      toJson (replaySubtype ctx [] id 1), toJson (replaySubtype ctx [] id id)])
  return Json.arr results

structure Projection where
  body : CertBody
  decls : List Int
  generation : Int
  params : List Int
  deriving FromJson

def certResults (ctx : Subtype.Ctx) (p : Projection) : Json :=
  let b := p.body
  let f : HotBody := ⟨1, b, [], fun _ => false, fun _ => false, fun _ _ => false, fun _ _ _ _ => false, fun _ => -1, fun _ _ => false⟩
  let prior : HotSignature := ⟨1, List.replicate 10 0, 0, false, [3], 3, []⟩
  let slot : HotSlot := ⟨1, [], prior, { prior with decls := p.decls, params := p.params }, p.generation, [2]⟩
  let ret := fun (_ _ : Int) => false
  Json.arr #[toJson (gcVerifyMirInstanceCertWith b f.top ret f.callable f.repFits f.narrow f.tier f.complete),
    toJson ((List.range b.order.length).map fun (k : Nat) => certFailureWith b f.top ret f.callable f.repFits f.narrow k),
    toJson ((List.range b.order.length).map fun (k : Nat) =>
      gcCertFailureWith b f.top ret f.callable f.repFits f.narrow f.tier f.complete k),
    toJson (hotGeneration ctx slot), toJson (checkHotPatch ⟨ctx, [f], [f], [slot], []⟩)]

def runCases (j : Json) : Except String Json := do
  let samples ← j.getObjValAs? (Array Sample) "samples"
  let tables ← j.getObjValAs? (Array (Array Json)) "tables"
  let bodies ← j.getObjValAs? (Array Projection) "bodies"
  let rows ← tables.mapM (·.mapM row)
  let some seed := rows[0]? | throw "missing table"
  return Json.mkObj [("samples", .arr (samples.map probe)), ("tables", .arr (rows.map tableResults)),
    ("bodies", .arr (bodies.map (certResults (context seed))))]

def main (args : List String) : IO Unit := do
  let [input, output, ts] := args | throw (IO.userError "expected input, output and probe paths")
  let some (_, body) := probes.find? (·.1 == "selftest.gen.ts") | throw (IO.userError "missing probes")
  let text ← IO.FS.readFile input
  let answer ← IO.ofExcept (Json.parse text >>= runCases)
  IO.FS.writeFile output answer.compress
  IO.FS.writeFile ts body
