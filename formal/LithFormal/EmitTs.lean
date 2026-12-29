import Lean

/-! `ts_def`: one surface definition, two readers.

The Lean kernel elaborates the real definition that the theorems talk about. The
same surface syntax, before elaboration breaks it apart, is translated 1:1 into
readable TypeScript: `match` → `switch`, `if` → `if`, `let` → `const`,
`.all/.any` → `.every/.some`, with the original names and symbolic constants.
Unsupported syntax fails closed; there is no kernel-term decompilation and no
handwritten TypeScript body anywhere. -/

register_option lith.tsFile : String := {
  defValue := ""
  descr := "compiler source file (relative to packages/compiler/src) that receives ts_def output" }

namespace LithFormal.EmitTs
open Lean Elab Command

/-- How a Lean name is spelled in TypeScript. -/
inductive Kind where
  /-- A constant exported by `module`; tsc checks its literal type against `value`. -/
  | const (value : String)
  /-- A type spelled `ts` (generic when it mentions the type-id parameter `Id`). -/
  | type (generic : Bool)
  /-- An inductive whose constructors are objects discriminated by `field = pre ++ CTOR`. -/
  | tagged (field pre : String) (generic : Bool)
  /-- A nullary inductive whose constructors are string literals (spelled inline, or by a named type). -/
  | strings (named : Bool)
  /-- A structure emitted as a TypeScript interface into `module`. -/
  | iface (generic : Bool)
  /-- An emitted `ts_def` (function or constant) living in `module`. -/
  | fn
  /-- A `private ts_def`: emitted without `export`, callable only from `module` itself. -/
  | fnPrivate
  deriving Inhabited

structure Entry where
  lean : Name
  ts : String
  module : String
  kind : Kind
  deriving Inhabited

structure Export where
  file : String
  name : String
  /-- The Lean definition every audited theorem must mention (functions only). -/
  model : Option Name
  code : String
  imports : Array (String × String × Bool)
  checks : Array (String × String)
  /-- The Lean module holding the definition (`LithFormal/EngineTypes/TypeEntry.lean`). -/
  source : String
  /-- Loop helpers the code calls (emitted once per file). -/
  helpers : Array String := #[]
  deriving Inhabited

initialize entries : SimplePersistentEnvExtension Entry (Array Entry) ←
  registerSimplePersistentEnvExtension {
    addEntryFn := Array.push
    addImportedFn := fun es => es.foldl (· ++ ·) #[] }

private initialize exports : SimplePersistentEnvExtension Export (Array Export) ←
  registerSimplePersistentEnvExtension {
    addEntryFn := Array.push
    addImportedFn := fun es => es.foldl (· ++ ·) #[] }

def registeredExports (env : Environment) : Array Export := exports.getState env

def findEntry (env : Environment) (n : Name) : Option Entry :=
  (entries.getState env).find? (·.lean == n)

/-- `objectKw` → `OBJECT_KW`. -/
def upperSnake (s : String) : String := Id.run do
  let mut out := ""
  for c in s.toList do
    if c.isUpper && !out.isEmpty then out := out.push '_'
    out := out.push c.toUpper
  return out

def lastString : Name → String
  | .str _ s => s
  | n => n.toString

/-- Relative ES import path between two files under packages/compiler/src. -/
def relImport (fromFile toFile : String) : String := Id.run do
  let fromDirs := (fromFile.splitOn "/").dropLast
  let toParts := toFile.splitOn "/"
  let mut common := 0
  while common < fromDirs.length && common + 1 < toParts.length &&
      fromDirs[common]! == toParts[common]! do
    common := common + 1
  let ups := fromDirs.length - common
  let rest := String.intercalate "/" (toParts.drop common)
  return (if ups == 0 then "./" else String.join (List.replicate ups "../")) ++ rest

/-! ## Table and loop primitives (Engine-MirCert reads `MirBody`'s `Int32Array` tables)

Each has one fixed TypeScript spelling. `wordAt t k d` is `(t[k] ?? d)`: an `Int32Array`
read is `undefined` outside `[0, length)`, exactly where the Lean list has no element.
`hasBits w f` is `(w & f) !== 0`; for a single bit `f = 2^j` (j ≤ 30) and an int32 `w`,
bit j of the two's complement word is `⌊w / 2^j⌋ mod 2`. The loops become one emitted
helper each (a `for` over `0 ≤ k < n`; a negative `n` runs zero times, like `toNat`). -/

def wordAt (t : List Int) (k d : Int) : Int := if k < 0 then d else t.getD k.toNat d
def hasBits (w f : Int) : Bool := (w / f) % 2 != 0
def allBelow (n : Int) (p : Int → Bool) : Bool := (List.range n.toNat).all fun (k : Nat) => p k
def anyBelow (n : Int) (p : Int → Bool) : Bool := (List.range n.toNat).any fun (k : Nat) => p k
def countBelow (n : Int) (p : Int → Bool) : Int := ((List.range n.toNat).filter fun (k : Nat) => p k).length

theorem allBelow_spec {n : Int} {p : Int → Bool} (h : allBelow n p = true) :
    ∀ k, 0 ≤ k → k < n → p k = true := by
  intro k h0 hk
  unfold allBelow at h
  rw [List.all_eq_true] at h
  have := h k.toNat (List.mem_range.mpr (by omega))
  rwa [Int.toNat_of_nonneg h0] at this

theorem allBelow_of {n : Int} {p : Int → Bool} (h : ∀ k, 0 ≤ k → k < n → p k = true) :
    allBelow n p = true := by
  unfold allBelow
  rw [List.all_eq_true]
  intro k hk
  exact h k (by omega) (by have := List.mem_range.mp hk; omega)

theorem anyBelow_spec {n : Int} {p : Int → Bool} (h : anyBelow n p = true) :
    ∃ k, 0 ≤ k ∧ k < n ∧ p k = true := by
  unfold anyBelow at h
  rw [List.any_eq_true] at h
  obtain ⟨k, hk, hp⟩ := h
  exact ⟨k, by omega, by have := List.mem_range.mp hk; omega, hp⟩

/-- The emitted helper behind each loop primitive. -/
def loopHelper : String → Option String
  | "allBelow" => some "function allBelow(n: number, p: (k: number) => boolean): boolean {\n  for (let k = 0; k < n; k++) if (!p(k)) return false;\n  return true;\n}\n"
  | "anyBelow" => some "function anyBelow(n: number, p: (k: number) => boolean): boolean {\n  for (let k = 0; k < n; k++) if (p(k)) return true;\n  return false;\n}\n"
  | "countBelow" => some "function countBelow(n: number, p: (k: number) => boolean): number {\n  let count = 0;\n  for (let k = 0; k < n; k++) if (p(k)) count++;\n  return count;\n}\n"
  | _ => none

/-! ## Translation state -/

/-- A `ts_def` whose self-calls are all in tail position is emitted as `for (;;)`: a tail call reassigns the
parameters and `continue`s, so no recursion depth (a 10,000-element list used to overflow the stack). -/
structure LoopInfo where
  fn : Name
  params : Array Name
  /-- List parameters a tail call advances: each carries an offset variable `<p>_off` instead of a `slice(1)` copy. -/
  views : Array Name := #[]

structure St where
  file : String
  loop? : Option LoopInfo := none
  imports : Array (String × String × Bool) := #[]
  checks : Array (String × String) := #[]
  generic : Bool := false
  /-- Loop helpers (`loopHelper`) the translated code calls. -/
  helpers : Array String := #[]

abbrev TM := StateRefT St CommandElabM

/-- A local in scope: its TypeScript spelling and (when known) its Lean type. -/
structure Local where
  name : Name
  code : String
  type? : Option Expr
  /-- A loop list parameter: its offset variable (the list is `code.slice(offset)`). -/
  view? : Option String := none
  /-- The tail of this view parameter (bound by `x :: xs`); passing it in the same slot is an offset bump. -/
  tailOf? : Option Name := none

def useImport (module name : String) (typeOnly : Bool) : TM Unit := do
  let s ← get
  if module == "" || module == s.file then return
  unless s.imports.contains (module, name, typeOnly) do
    set { s with imports := s.imports.push (module, name, typeOnly) }

def useEntry (e : Entry) (typeOnly : Bool) : TM Unit := do
  useImport e.module (e.ts.splitOn "<").head! typeOnly
  if let .const v := e.kind then
    unless (← get).checks.contains (e.ts, v) do
      modify fun s => { s with checks := s.checks.push (e.ts, v) }

def headConst? (e : Expr) : Option Name := e.consumeMData.getAppFn.constName?

/-! ## Types -/

def ctorNames (env : Environment) (ind : Name) : List Name :=
  match env.find? ind with
  | some (.inductInfo i) => i.ctors
  | _ => []

partial def tsType (e : Expr) : TM String := do
  let e := e.consumeMData
  let env ← getEnv
  if let .forallE _ _ _ _ := e then
    -- A callback: `(a0: A, a1: B) => R`.
    let rec params : Expr → Nat → TM (Array String × String)
      | .forallE _ t b _, i => do
        if b.hasLooseBVars then throwError "ts_def: dependent function type {e}"
        let (ps, r) ← params b (i + 1)
        return (#["a" ++ toString i ++ ": " ++ (← tsType t)] ++ ps, r)
      | r, _ => do return (#[], ← tsType r)
    let (ps, r) ← params e 0
    return "(" ++ ", ".intercalate ps.toList ++ ") => " ++ r
  let args := e.getAppArgs
  match e.getAppFn.constName?, args.size with
  | some ``Nat, 0 | some ``Int, 0 | some ``Float, 0 => return "number"
  | some ``Bool, 0 => return "boolean"
  | some ``String, 0 => return "string"
  | some ``List, 1 =>
    let inner ← tsType args[0]!
    let inner := if inner.contains ' ' then "(" ++ inner ++ ")" else inner
    return "readonly " ++ inner ++ "[]"
  | some ``Option, 1 =>
    let inner ← tsType args[0]!
    return (if inner.contains '=' then "(" ++ inner ++ ")" else inner) ++ " | undefined"
  | some ``Prod, 2 => return "[" ++ (← tsType args[0]!) ++ ", " ++ (← tsType args[1]!) ++ "]"
  | some n, 0 =>
    match findEntry env n with
    | some ent =>
      match ent.kind with
      | .type g | .tagged _ _ g | .iface g =>
        if g then modify fun s => { s with generic := true }
        useEntry ent true
        return ent.ts
      | .strings true => useEntry ent true; return ent.ts
      | .strings false =>
        return " | ".intercalate ((ctorNames env n).map fun c => "\"" ++ lastString c ++ "\"")
      | _ => throwError "ts_def: {n} is not a type"
    | none => throwError "ts_def: no TypeScript spelling for type {n} (ts_type / ts_tagged / ts_interface)"
  | _, _ => throwError "ts_def: unsupported type {e}"

/-! ## Expressions

Each translated expression carries its JS precedence (20 primary … 3 conditional)
and its top-level operator, so the output keeps only the parentheses a reader needs. -/

structure Code where
  text : String
  prec : Nat
  op : String := ""
  /-- Array literals keep their elements (spreads included) so `++` chains flatten. -/
  elems? : Option (Array String) := none

def Code.atom (t : String) : Code := ⟨t, 20, "", none⟩

/-- `[]` is one shared frozen constant (`EMPTY_LIST`, declared once per file): a hot path that passes the empty list
(`resolvedId` → `unwrapDelayed(fuel, ctx, [], id)`) allocates nothing. -/
def Code.array (elems : Array String) : Code :=
  ⟨if elems.isEmpty then "EMPTY_LIST" else "[" ++ ", ".intercalate elems.toList ++ "]", 20, "", some elems⟩

def Code.spread (c : Code) : Array String :=
  if c.op == "{}" then #["..." ++ c.text] else
  c.elems?.getD #["..." ++ (if c.prec < 20 then "(" ++ c.text ++ ")" else c.text)]

/-- A long array result is laid out one element per line. -/
def Code.layout (c : Code) (ind : String) : String :=
  match c.elems? with
  | some es => if c.text.length + ind.length > 100 && es.size > 1 then
      let (o, e) := if c.op == "{}" then ("{", "}") else ("[", "]")
      o ++ "\n" ++ String.join (es.toList.map (ind ++ "  " ++ · ++ ",\n")) ++ ind ++ e else c.text
  | none => c.text

def wrap (c : Code) (need : Nat) : String :=
  if c.prec < need then "(" ++ c.text ++ ")" else c.text

/-- `&&` / `||` operands: a same-operator chain reads flat, a mixed one gets parentheses. -/
def logical (c : Code) (op : String) (left : Bool) : String :=
  if c.op == op && left then c.text
  else if c.op == "&&" || c.op == "||" then "(" ++ c.text ++ ")"
  else wrap c 5

def binary (op : String) (prec : Nat) (a b : Code) : Code :=
  if op == "&&" || op == "||" then ⟨logical a op true ++ " " ++ op ++ " " ++ logical b op false, 4, op, none⟩
  else if op == "**" then ⟨wrap a (prec + 1) ++ " ** " ++ wrap b prec, prec, op, none⟩
  -- Equality never chains silently: `(x === y) === strict`.
  else if prec == 9 then ⟨wrap a 10 ++ " " ++ op ++ " " ++ wrap b 10, prec, op, none⟩
  else ⟨wrap a prec ++ " " ++ op ++ " " ++ wrap b (prec + 1), prec, op, none⟩

/-- An object literal; long ones are laid out one field per line by `Code.layout`. -/
def Code.object (fields : Array String) : Code :=
  ⟨"{ " ++ ", ".intercalate fields.toList ++ " }", 20, "{}", some fields⟩

def jsString (s : String) : String :=
  "\"" ++ (s.replace "\\" "\\\\" |>.replace "\"" "\\\"") ++ "\""

/-- Constructor fields: binder names (the TypeScript field names) and types. -/
def forallFields (skip : Nat) : Expr → Nat → Array (String × Expr) → Array (String × Expr)
  | .forallE n t b _, i, acc => forallFields skip b (i + 1) (if i < skip then acc else acc.push (lastString n, t))
  | _, _, acc => acc

def ctorFields (env : Environment) (ctor : Name) : Option (Name × Array (String × Expr)) :=
  match env.find? ctor with
  | some (.ctorInfo ci) => some (ci.induct, forallFields ci.numParams ci.type 0 #[])
  | _ => none

def resolve? (id : Syntax) : TM (Option Name) := do
  try return some (← liftCoreM (realizeGlobalConstNoOverloadWithInfo id))
  catch _ => return none

def methodName : String → Option String
  | "map" => some "map" | "filter" => some "filter" | "flatMap" => some "flatMap"
  | "all" => some "every" | "any" => some "some" | "foldl" => some "reduce"
  | "contains" => some "includes" | "find?" => some "find"
  | _ => none

/-! ## Expressions, `match` and statements (one mutual block)

For `match`, the discriminant's inductive decides the TypeScript form: a tagged inductive
switches on its discriminator field, `Option` tests against `undefined`.
Constructor binders become field reads on the (narrowed) discriminant. -/

/-- A local read through its field path; a loop list parameter reads through its offset variable. -/
def localBase (l : Local) (fields : List String) : Code × List String :=
  match l.view?, fields with
  | some off, "head?" :: rest => (.atom (l.code ++ "[" ++ off ++ "]"), rest)
  | some off, "tail" :: rest => (.atom (l.code ++ ".slice(" ++ off ++ " + 1)"), rest)
  | some off, "isEmpty" :: rest => (⟨off ++ " >= " ++ l.code ++ ".length", 10, ">=", none⟩, rest)
  | some off, "length" :: rest => (⟨l.code ++ ".length - " ++ off, 12, "-", none⟩, rest)
  | some off, rest => (.atom (l.code ++ ".slice(" ++ off ++ ")"), rest)
  | none, rest => (.atom l.code, rest)

/-- A binder of a `[]` / `x :: xs` / `n + 1` pattern. `inline`: no `const`, the code is spelled at each use. -/
structure Bind where
  name : Name
  code : String
  inline : Bool := false
  tailOf? : Option Name := none

/-! ### Tail-call loops

`countIdent`, `selfCalls` and `hasKind` look at the surface syntax of a `ts_def` body: it becomes a loop when it has no
closure and every self-call is the value of the function (through `if`, `let`, `match` arms and the right operand of
`&&` / `||`). -/

partial def countIdent (n : Name) : Syntax → Nat
  | .ident _ _ id _ => if id == n then 1 else 0
  | .node _ _ args => args.foldl (fun a x => a + countIdent n x) 0
  | _ => 0

partial def hasKind (k : SyntaxNodeKind) : Syntax → Bool
  | .node _ kind args => kind == k || args.any (hasKind k)
  | _ => false

/-- Arguments of every self-call in tail position. -/
partial def selfCalls (n : Name) (s : Syntax) : Array (Array Syntax) :=
  match s with
  | `(($x)) => selfCalls n x
  | `(if $_c then $t else $e) => selfCalls n t ++ selfCalls n e
  | `(let $_x:ident := $_v; $b) | `(let $_x:ident : $_ := $_v; $b) => selfCalls n b
  | `($_a && $b) | `($_a ∧ $b) | `($_a || $b) | `($_a ∨ $b) => selfCalls n b
  | `($f $args*) => if f.raw.isIdent && f.raw.getId == n then #[args.map (·.raw)] else #[]
  | _ =>
    if s.getKind == ``Lean.Parser.Term.match then
      s[5][0].getArgs.foldl (fun acc alt => acc ++ selfCalls n alt[3]) #[]
    else #[]

/-- `xs` bound as the tail of parameter `d` by a `x :: xs` pattern, anywhere in the body. -/
partial def consAliases (params : Array Name) (s : Syntax) : List (Name × Name) :=
  let here := if s.getKind == ``Lean.Parser.Term.match && s[3].getSepArgs.size == 1 then
      let d := s[3].getSepArgs[0]![1]
      if d.isIdent && params.contains d.getId then
        s[5][0].getArgs.toList.flatMap fun alt => alt[1].getSepArgs.toList.flatMap fun p =>
          p.getSepArgs.toList.filterMap fun q => match q with
            | `($_x:ident :: $xs:ident) => some (xs.getId, d.getId)
            | _ => none
      else []
    else []
  match s with
  | .node _ _ args => here ++ args.toList.flatMap (consAliases params)
  | _ => here

/-- The loop plan of a `ts_def`: none when a self-call is not a tail call (or the body has a closure that could
capture a reassigned parameter). -/
def loopPlan (fn : Name) (params : Array Name) (body : Syntax) : Option LoopInfo :=
  let calls := selfCalls fn body
  if calls.isEmpty || countIdent fn body != calls.size || hasKind ``Lean.Parser.Term.fun body
      || calls.any (·.size != params.size) then none
  else
    let aliases := consAliases params body
    let advanced := (params.toList.zipIdx.filter fun (p, i) => calls.any fun args =>
      let a := args[i]!
      a.isIdent && (a.getId == p ++ `tail ||
        ((aliases.find? (·.1 == a.getId)).map (·.2) == some p))).map (·.1)
    some { fn, params, views := advanced.toArray }

mutual

/-- A `Name` whose head is a local: `sig.params` → `sig.params`. -/
partial def localPath (locals : List Local) (n : Name) : Option (Local × List String) :=
  let parts := n.components.map lastString
  match parts with
  | [] => none
  | p :: rest => (locals.find? (·.name == .mkSimple p)).map (·, rest)

partial def fieldAccess (base : Code) (fields : List String) : Code :=
  fields.foldl (fun c f =>
    if f == "isEmpty" then ⟨wrap c 20 ++ ".length === 0", 9, "===", none⟩
    else if f == "isSome" then ⟨wrap c 10 ++ " !== undefined", 9, "!==", none⟩
    else if f == "isNone" then ⟨wrap c 10 ++ " === undefined", 9, "===", none⟩
    else if f == "isNaN" then .atom ("Number.isNaN(" ++ c.text ++ ")")
    else if f == "head?" then .atom (wrap c 20 ++ "[0]")
    else if f == "tail" then .atom (wrap c 20 ++ ".slice(1)")
    else if f == "dropLast" then .atom (wrap c 20 ++ ".slice(0, -1)")
    -- The receiver is a name, so repeating it is free.
    else if f == "getLast?" then .atom (wrap c 20 ++ "[" ++ wrap c 20 ++ ".length - 1]")
    else ⟨wrap c 20 ++ "." ++ f, 20, "", none⟩) base

/-- A constructor applied to its fields becomes the TypeScript value it models. -/
partial def ctorValue (locals : List Local) (ctor : Name) (args : Array Syntax) : TM Code := do
  let env ← getEnv
  if ctor == ``Option.some then
    unless args.size == 1 do throwError "ts_def: some takes one argument"
    return ← expr locals args[0]!
  if ctor == ``Option.none then return .atom "undefined"
  let some (ind, fields) := ctorFields env ctor | throwError "ts_def: {ctor} is not a constructor"
  unless fields.size == args.size do throwError "ts_def: {ctor} must be fully applied"
  let vals ← args.mapM fun a => do return (← expr locals a).text
  match (findEntry env ind).map (·.kind) with
  | some (Kind.strings _) => return .atom (jsString (lastString ctor))
  | some (Kind.tagged field pre _) =>
    let tag := pre ++ upperSnake (lastString ctor)
    useImport (findEntry env ind).get!.module tag false
    let parts := #[field ++ ": " ++ tag] ++ (fields.zip vals).map fun ((f, _), v) => f ++ ": " ++ v
    return .object parts
  | some (Kind.iface _) | some (Kind.type _) =>
    if ind == ``Prod then return .atom ("[" ++ ", ".intercalate vals.toList ++ "]")
    let parts := (fields.zip vals).map fun ((f, _), v) => f ++ ": " ++ v
    return .object parts
  | _ =>
    if ind == ``Prod then return .atom ("[" ++ ", ".intercalate vals.toList ++ "]")
    throwError "ts_def: constructor of {ind} has no TypeScript spelling"

partial def global (locals : List Local) (id : Syntax) (args : Array Syntax) : TM Code := do
  let some n ← resolve? id | throwError "ts_def: unknown name {id}"
  let env ← getEnv
  if n == ``decide && args.size == 1 then return ← expr locals args[0]!
  if n == ``String.append && args.size == 2 then
    return binary "+" 12 (← expr locals args[0]!) (← expr locals args[1]!)
  if (n == ``min || n == ``max) && args.size == 2 then
    let xs ← args.mapM fun a => do return (← expr locals a).text
    return .atom ("Math." ++ lastString n ++ "(" ++ ", ".intercalate xs.toList ++ ")")
  if n == ``wordAt && args.size == 3 then
    let t ← expr locals args[0]!
    return .atom ("(" ++ wrap t 20 ++ "[" ++ (← expr locals args[1]!).text ++ "] ?? " ++
      wrap (← expr locals args[2]!) 5 ++ ")")
  if n == ``hasBits && args.size == 2 then
    let w ← expr locals args[0]!
    let f ← expr locals args[1]!
    return ⟨"(" ++ wrap w 9 ++ " & " ++ wrap f 9 ++ ") !== 0", 9, "!==", none⟩
  if (n == ``allBelow || n == ``anyBelow || n == ``countBelow) && args.size == 2 then
    let name := lastString n
    unless (← get).helpers.contains name do modify fun s => { s with helpers := s.helpers.push name }
    let xs ← args.mapM fun a => do return (← expr locals a).text
    return .atom (name ++ "(" ++ ", ".intercalate xs.toList ++ ")")
  if let some (.ctorInfo _) := env.find? n then return ← ctorValue locals n args
  match findEntry env n with
  | some ent =>
    useEntry ent false
    match ent.kind, args.size with
    | .const _, 0 | .fn, 0 | .fnPrivate, 0 => return .atom ent.ts
    | .fn, _ | .fnPrivate, _ =>
      if ent.kind matches .fnPrivate && ent.module != (← get).file then
        throwError "ts_def: {n} is private to {ent.module}"
      -- (the call below is the same for exported and private helpers)
      let xs ← args.mapM fun a => do return (← expr locals a).text
      return .atom (ent.ts ++ "(" ++ ", ".intercalate xs.toList ++ ")")
    | _, _ => throwError "ts_def: {n} cannot be applied here"
  | none => throwError "ts_def: {n} has no TypeScript spelling (ts_const / ts_def)"

partial def method (locals : List Local) (recv : Code) (name : String) (args : Array Syntax) : TM Code := do
  let xs ← args.mapM fun a => do return (← expr locals a).text
  if name == "drop" && xs.size == 1 then return .atom (wrap recv 20 ++ ".slice(" ++ xs[0]! ++ ")")
  if name == "take" && xs.size == 1 then return .atom (wrap recv 20 ++ ".slice(0, " ++ xs[0]! ++ ")")
  -- A function-valued field (a context callback) is called as a method, keeping its receiver.
  let some js := methodName name | return .atom (wrap recv 20 ++ "." ++ name ++ "(" ++ ", ".intercalate xs.toList ++ ")")
  return ⟨wrap recv 20 ++ "." ++ js ++ "(" ++ ", ".intercalate xs.toList ++ ")", 20, "", none⟩

partial def app (locals : List Local) (f : Syntax) (args : Array Syntax) : TM Code := do
  if f.isIdent then
    if let some (l, fields) := localPath locals f.getId then
      match fields.reverse with
      | m :: path =>
        let (base, rest) := localBase l path.reverse
        return ← method locals (fieldAccess base rest) m args
      | [] =>
        -- A function-typed parameter (`top : Int → Bool`), a callback parameter or a callback bound by `some f`.
        let xs ← args.mapM fun a => do return (← expr locals a).text
        return .atom (l.code ++ "(" ++ ", ".intercalate xs.toList ++ ")")
    return ← global locals f args
  match f with
  | `($e:term.$m:ident) => method locals (← expr locals e) (lastString m.getId) args
  | _ => throwError "ts_def: unsupported application head {f}"

partial def expr (locals : List Local) (s : Syntax) : TM Code := do
  if let some n := s.isNatLit? then return .atom (toString n)
  if let some str := s.isStrLit? then return .atom (jsString str)
  match s with
  | `(true) => return .atom "true"
  | `(false) => return .atom "false"
  | `(none) => return .atom "undefined"
  | _ => pure ()
  if s.isIdent then
    if let some (l, fields) := localPath locals s.getId then
      let (base, rest) := localBase l fields
      return fieldAccess base rest
    return ← global locals s #[]
  match s with
  | `(($x)) => expr locals x
  | `(($x : $_)) => expr locals x
  | `(!$x) => return ⟨"!" ++ wrap (← expr locals x) 15, 15, "!", none⟩
  | `(-$x) => return ⟨"-" ++ wrap (← expr locals x) 15, 15, "-", none⟩
  | `($a == $b) | `($a = $b) => return binary "===" 9 (← expr locals a) (← expr locals b)
  | `($a != $b) | `($a ≠ $b) => return binary "!==" 9 (← expr locals a) (← expr locals b)
  | `($a && $b) | `($a ∧ $b) => return binary "&&" 5 (← expr locals a) (← expr locals b)
  | `($a || $b) | `($a ∨ $b) => return binary "||" 4 (← expr locals a) (← expr locals b)
  | `($a < $b) => return binary "<" 10 (← expr locals a) (← expr locals b)
  | `($a ≤ $b) | `($a <= $b) => return binary "<=" 10 (← expr locals a) (← expr locals b)
  | `($a > $b) => return binary ">" 10 (← expr locals a) (← expr locals b)
  | `($a ≥ $b) | `($a >= $b) => return binary ">=" 10 (← expr locals a) (← expr locals b)
  | `($a + $b) => return binary "+" 12 (← expr locals a) (← expr locals b)
  | `($a - $b) => return binary "-" 12 (← expr locals a) (← expr locals b)
  | `($a * $b) => return binary "*" 13 (← expr locals a) (← expr locals b)
  | `($a ^ $b) => return binary "**" 14 (← expr locals a) (← expr locals b)
  | `($a &&& $b) => return binary "&" 8 (← expr locals a) (← expr locals b)
  | `($a ||| $b) => return binary "|" 6 (← expr locals a) (← expr locals b)
  -- `Int >>> Nat` is the arithmetic shift `⌊a / 2^b⌋`: JavaScript `>>` on an int32.
  | `($a >>> $b) => return binary ">>" 11 (← expr locals a) (← expr locals b)
  -- `a % 2^j` (Euclidean, non-negative) is the low-bit mask `a & (2^j - 1)` on an int32.
  | `($a % $b) =>
    let some m := b.raw.isNatLit? | throwErrorAt b "ts_def: % needs a literal power of two"
    unless m > 0 && m &&& (m - 1) == 0 do throwErrorAt b "ts_def: % needs a literal power of two"
    return binary "&" 8 (← expr locals a) (.atom (toString (m - 1)))
  | `($a ++ $b) => return .array ((← expr locals a).spread ++ (← expr locals b).spread)
  | `($a :: $b) => return .array (#[(← expr locals a).text] ++ (← expr locals b).spread)

  | `(if $c then $t else $e) =>
    return ⟨wrap (← expr locals c) 4 ++ " ? " ++ wrap (← expr locals t) 3 ++ " : " ++
      wrap (← expr locals e) 3, 3, "?", none⟩
  | `([$xs,*]) => return .array (← xs.getElems.mapM fun x => do return (← expr locals x).text)
  | `(($a, $b)) => return .atom ("[" ++ (← expr locals a).text ++ ", " ++ (← expr locals b).text ++ "]")
  | `(fun $xs:ident* => $b) =>
    let ls := xs.toList.map fun x => { name := x.getId, code := lastString x.getId, type? := none : Local }
    let body ← expr (ls ++ locals) b
    let ps := ", ".intercalate (ls.map (·.code))
    let text := if body.op == "{}" then "(" ++ body.text ++ ")" else wrap body 3
    return ⟨"(" ++ ps ++ ") => " ++ text, 2, "=>", none⟩
  | `($e:term.$i:fieldIdx) =>
    let k := (i.raw.isFieldIdx?.getD 1) - 1
    return .atom (wrap (← expr locals e) 20 ++ "[" ++ toString k ++ "]")
  | `($e:term.$m:ident) => return fieldAccess (← expr locals e) (m.getId.components.map lastString)
  | `($e matches $[$ps]|*) =>
    -- `e matches .a | .b`: a tag test, which TypeScript also uses to narrow `e`.
    let (d, ty?) ← discriminant locals e
    let tests ← ps.mapM fun p => do
      let some (c, _) ← patternCtor ty? p | throwErrorAt p "ts_def: matches needs a constructor"
      let some (.ctorInfo ci) := (← getEnv).find? c | throwErrorAt p "ts_def: {c}"
      tagTest d ci.induct c
    return if tests.size == 1 then ⟨tests[0]!, 9, "===", none⟩
      else ⟨" || ".intercalate tests.toList, 4, "||", none⟩
  | `($f $args*) => app locals f args
  | _ =>
    if s.getKind == ``Lean.Parser.Term.match then return ← matchExpr locals s
    throwErrorAt s "ts_def: unsupported expression"

partial def matchParts (s : Syntax) : TM (Syntax × Array (Array Syntax × Syntax)) := do
  let discrs := s[3].getSepArgs
  unless discrs.size == 1 do throwErrorAt s "ts_def: match on exactly one value"
  let d := discrs[0]![1]
  let alts ← s[5][0].getArgs.mapM fun alt => do
    let pats := alt[1].getSepArgs.map fun p => p.getSepArgs
    unless pats.all (·.size == 1) do throwErrorAt alt "ts_def: one pattern per alternative"
    return (pats.map (·[0]!), alt[3])
  return (d, alts)

/-- The constructor and binders of one pattern (`.ctor a b`, `Ind.ctor a b`, `some x`, `_`). -/
partial def patternCtor (ind? : Option Name) (p : Syntax) : TM (Option (Name × Array Syntax)) := do
  if p.isOfKind ``Lean.Parser.Term.hole then return none
  let (head, args) := match p with
    | `($f $as*) => (f.raw, as.map (·.raw))
    | _ => (p, #[])
  let env ← getEnv
  let name? ← match head with
    | `(.$c:ident) => pure (ind?.map (· ++ c.getId))
    | _ => if head.isIdent then resolve? head else pure none
  let some name := name? | throwErrorAt p "ts_def: unsupported pattern"
  let some (.ctorInfo _) := env.find? name | throwErrorAt p "ts_def: {name} is not a constructor"
  return some (name, args)

/-- Locals bound by a pattern: each binder reads its constructor field from `d`. -/
partial def bindPattern (d : Code) (ctor : Name) (binders : Array Syntax) : TM (List Local) := do
  -- A binder is a name or `_`. A nested constructor pattern would test only the outer tag and silently accept
  -- more than the Lean `match`, so it is an error: bind a name and `match` on it.
  let check (b : Syntax) : TM Unit := do
    unless b.isIdent || b.isOfKind ``Lean.Parser.Term.hole do
      throwErrorAt b "ts_def: nested pattern {b}: bind a name and match on it"
  if ctor == ``Option.some then
    let b := binders[0]!
    check b
    return if b.isIdent then [{ name := b.getId, code := d.text, type? := none }] else []
  let some (_, fields) := ctorFields (← getEnv) ctor | throwError "ts_def: {ctor}"
  unless fields.size == binders.size do throwError "ts_def: {ctor} pattern must bind every field"
  for b in binders do check b
  return (binders.zip fields).toList.filterMap fun (b, (f, t)) =>
    if b.isIdent then some { name := b.getId, code := wrap d 20 ++ "." ++ f, type? := some t } else none

partial def discriminant (locals : List Local) (d : Syntax) : TM (Code × Option Name) := do
  let c ← expr locals d
  let ty? := if d.isIdent then (localPath locals d.getId).bind fun (l, fs) =>
    if fs.isEmpty then l.type?.bind headConst? else none else none
  return (c, ty?)

partial def inductiveOf (ty? : Option Name) (alts : Array (Array Syntax × Syntax)) : TM Name := do
  if let some ty := ty? then return ty
  for (pats, _) in alts do
    for p in pats do
      if let some (c, _) ← patternCtor none p then
        if let some (.ctorInfo ci) := (← getEnv).find? c then return ci.induct
  throwError "ts_def: cannot tell what this match inspects"

partial def tagTest (d : Code) (ind : Name) (ctor : Name) : TM String := do
  let env ← getEnv
  match (findEntry env ind).map (·.kind) with
  | some (Kind.tagged field pre _) =>
    let tag := pre ++ upperSnake (lastString ctor)
    useImport (findEntry env ind).get!.module tag false
    return wrap d 20 ++ "." ++ field ++ " === " ++ tag
  | some (Kind.strings _) => return wrap d 10 ++ " === " ++ jsString (lastString ctor)
  | _ => throwError "ts_def: {ind} is not a tagged inductive"

/-- The loop view of a discriminant: its list code, offset variable and parameter name. -/
partial def viewOf (locals : List Local) (d : Syntax) : Option (String × String × Name) :=
  if d.isIdent then (localPath locals d.getId).bind fun (l, fs) =>
    if fs.isEmpty then l.view?.map fun off => (l.code, off, l.name) else none
  else none

/-- `0` / `n + 1` (Nat) and `[]` / `x :: xs` (List) patterns: the emptiness test and the binders. -/
partial def shapePattern (d : Code) (view? : Option (String × String × Name)) (p : Syntax) :
    TM (Option (String × List Bind)) := do
  if p.isOfKind ``Lean.Parser.Term.hole then return some ("true", [])
  if p.isNatLit? == some 0 then return some (wrap d 10 ++ " === 0", [])
  match p with
  | `($n:ident + 1) => return some (wrap d 10 ++ " !== 0", [{ name := n.getId, code := wrap d 12 ++ " - 1" }])
  | `([]) =>
    match view? with
    | some (l, off, _) => return some (off ++ " >= " ++ l ++ ".length", [])
    | none => return some (wrap d 20 ++ ".length === 0", [])
  | `($x:ident :: $xs:ident) =>
    match view? with
    | some (l, off, pn) =>
      return some (off ++ " < " ++ l ++ ".length", [{ name := x.getId, code := l ++ "[" ++ off ++ "]!" },
        { name := xs.getId, code := l ++ ".slice(" ++ off ++ " + 1)", inline := true, tailOf? := some pn }])
    | none =>
      return some (wrap d 20 ++ ".length !== 0", [{ name := x.getId, code := wrap d 20 ++ "[0]!" },
        { name := xs.getId, code := wrap d 20 ++ ".slice(1)" }])
  | _ => return none

partial def isShapeMatch (alts : Array (Array Syntax × Syntax)) : TM Bool := do
  for (pats, _) in alts do
    for p in pats do
      unless p.isOfKind ``Lean.Parser.Term.hole do
        return (← shapePattern (.atom "x") none p).isSome
  return false

/-- Expression-position match: a conditional chain; the last arm is unconditional. -/
partial def matchExpr (locals : List Local) (s : Syntax) : TM Code := do
  let (d, alts) ← matchParts s
  if ← isShapeMatch alts then
    let (dc, _) ← discriminant locals d
    let view? := viewOf locals d
    let arms ← alts.mapM fun (pats, rhs) => do
      let some (test, binds) ← shapePattern dc view? pats[0]! | throwErrorAt pats[0]! "ts_def: mixed patterns"
      let ls := binds.map fun b =>
        { name := b.name, code := if b.inline then b.code else "(" ++ b.code ++ ")", type? := none, tailOf? := b.tailOf? : Local }
      return (test, ← expr (ls ++ locals) rhs)
    let some (_, last) := arms.back? | throwError "ts_def: empty match"
    let text := arms.pop.foldr (fun (test, c) acc => test ++ " ? " ++ wrap c 3 ++ " : " ++ acc) (wrap last 3)
    return ⟨text, 3, "?", none⟩
  let (dc, ty?) ← discriminant locals d
  let ind ← inductiveOf ty? alts
  let arms ← alts.mapM fun (pats, rhs) => do
    let some (ctor, bs) ← patternCtor ind pats[0]! | return (none, ← expr locals rhs)
    let ls ← bindPattern dc ctor bs
    let test ← if ind == ``Option then
        pure (wrap dc 10 ++ (if ctor == ``Option.some then " !== " else " === ") ++ "undefined")
      else do
        let tests ← pats.mapM fun p => do
          let some (c, _) ← patternCtor ind p | throwError "ts_def: mixed wildcard"
          tagTest dc ind c
        pure (" || ".intercalate tests.toList)
    return (some test, ← expr (ls ++ locals) rhs)
  let some (_, last) := arms.back? | throwError "ts_def: empty match"
  let text := arms.pop.foldr (fun (test, c) acc =>
    (test.getD "true") ++ " ? " ++ wrap c 3 ++ " : " ++ acc) (wrap last 3)
  return ⟨text, 3, "?", none⟩

partial def stmt (locals : List Local) (s : Syntax) (ind : String) : TM String := do
  match s with
  | `(if $c then $t else $e) =>
    let head := ind ++ "if (" ++ (← expr locals c).text ++ ") {\n" ++ (← stmt locals t (ind ++ "  "))
    match e with
    | `(if $_ then $_ else $_) =>
      let rest ← stmt locals e ind
      return head ++ ind ++ "} else " ++ rest.drop ind.length
    | _ => return head ++ ind ++ "} else {\n" ++ (← stmt locals e (ind ++ "  ")) ++ ind ++ "}\n"
  | `(let $x:ident := $v; $b) | `(let $x:ident : $_ := $v; $b) =>
    let line := ind ++ "const " ++ lastString x.getId ++ " = " ++ (← expr locals v).text ++ ";\n"
    let l : Local := { name := x.getId, code := lastString x.getId, type? := none }
    return line ++ (← stmt (l :: locals) b ind)
  | _ =>
    if s.getKind == ``Lean.Parser.Term.match then return ← matchStmt locals s ind
    tailStmt locals s ind

/-- A value in tail position: a `return`, or, inside a loop function, `&&` / `||` short-circuits and the self-call. -/
partial def tailStmt (locals : List Local) (s : Syntax) (ind : String) : TM String := do
  let ret : TM String := do return ind ++ "return " ++ (← expr locals s).layout ind ++ ";\n"
  let some lp := (← get).loop? | ret
  let tailCalls (x : Syntax) : Bool := (selfCalls lp.fn x).size > 0
  match s with
  | `(($x)) => if tailCalls x then stmt locals x ind else ret
  | `($a && $b) | `($a ∧ $b) =>
    if tailCalls b then return ind ++ "if (!" ++ wrap (← expr locals a) 15 ++ ") return false;\n" ++ (← stmt locals b ind)
    else ret
  | `($a || $b) | `($a ∨ $b) =>
    if tailCalls b then return ind ++ "if (" ++ (← expr locals a).text ++ ") return true;\n" ++ (← stmt locals b ind)
    else ret
  | `($f $args*) =>
    if f.raw.isIdent && f.raw.getId == lp.fn then tailCall locals lp (args.map (·.raw)) ind else ret
  | _ => ret

/-- A self-call as the value of the function: reassign the changed parameters, then `continue`. -/
partial def tailCall (locals : List Local) (lp : LoopInfo) (args : Array Syntax) (ind : String) : TM String := do
  -- (code to run, value computed before any assignment)
  let mut temps : Array String := #[]
  let mut assigns : Array String := #[]
  -- Offset bumps run after the one computed assignment, so that value sees the old offsets.
  let mut bumps : Array String := #[]
  for (p, a) in lp.params.zip args do
    let pc := lastString p
    if a.isIdent && a.getId == p then continue
    let isView := lp.views.contains p
    if isView then
      let advances := a.isIdent && (a.getId == p ++ `tail ||
        ((localPath locals a.getId).any fun (l, fs) => fs.isEmpty && l.tailOf? == some p))
      if advances then
        bumps := bumps.push (pc ++ "_off += 1;")
        continue
    let v := (← expr locals a).text
    temps := temps.push v
    assigns := assigns.push (pc ++ " = " ++ "\u0000" ++ toString (temps.size - 1) ++ ";")
    if isView then assigns := assigns.push (pc ++ "_off = 0;")
  let mut out := ""
  let direct := temps.size ≤ 1
  if !direct then
    for (v, i) in temps.toList.zipIdx do out := out ++ ind ++ "const next" ++ toString i ++ " = " ++ v ++ ";\n"
  for line in assigns ++ bumps do
    let spelled := match line.splitOn "\u0000" with
      | [pre, post] =>
        let i := (post.takeWhile Char.isDigit).toNat!
        pre ++ (if direct then temps[i]! else "next" ++ toString i) ++ post.dropWhile Char.isDigit
      | _ => line
    out := out ++ ind ++ spelled ++ "\n"
  return out ++ ind ++ "continue;\n"

partial def matchStmt (locals : List Local) (s : Syntax) (ind : String) : TM String := do
  let (d, alts) ← matchParts s
  let (dc, ty?) ← discriminant locals d
  if ← isShapeMatch alts then
    -- `if (n === 0) { … } else { const m = n - 1; … }`: binders become constants.
    let mut out := ""
    let mut first := true
    let mut left := alts.size
    let view? := viewOf locals d
    for (pats, rhs) in alts do
      left := left - 1
      let some (test, binds) ← shapePattern dc view? pats[0]! | throwErrorAt pats[0]! "ts_def: mixed patterns"
      -- Lean matches are exhaustive: the last arm needs no test.
      let test := if left == 0 && !first then "true" else test
      let decls := String.join ((binds.filter (!·.inline)).map fun b =>
        ind ++ "  const " ++ lastString b.name ++ " = " ++ b.code ++ ";\n")
      let ls := binds.map fun b =>
        { name := b.name, code := if b.inline then b.code else lastString b.name, type? := none, tailOf? := b.tailOf? : Local }
      let body := decls ++ (← stmt (ls ++ locals) rhs (ind ++ "  "))
      if test == "true" then
        out := out ++ (if first then ind ++ "{\n" else " else {\n") ++ body ++ ind ++ "}"
      else
        out := out ++ (if first then ind ++ "if (" else " else if (") ++ test ++ ") {\n" ++ body ++ ind ++ "}"
      first := false
    return out ++ "\n"
  let indName ← inductiveOf ty? alts
  if let some (Kind.strings _) := (findEntry (← getEnv) indName).map (·.kind) then
    let mut out := ind ++ "switch (" ++ dc.text ++ ") {\n"
    for (pats, rhs) in alts do
      let mut labels := ""
      for p in pats do
        match ← patternCtor indName p with
        | some (c, _) => labels := labels ++ "case " ++ jsString (lastString c) ++ ": "
        | none => labels := labels ++ "default: "
      let body ← stmt locals rhs (ind ++ "    ")
      let lines := (body.splitOn "\n").filter (· != "")
      if lines.length == 1 then out := out ++ ind ++ "  " ++ labels ++ lines[0]!.trimLeft ++ "\n"
      else out := out ++ ind ++ "  " ++ labels.trimRight ++ " {\n" ++ body ++ ind ++ "  }\n"
    return out ++ ind ++ "}\n"
  if indName == ``Option then
    let mut yes := ""; let mut no := ""
    for (pats, rhs) in alts do
      match ← patternCtor indName pats[0]! with
      | some (c, bs) =>
        let ls ← bindPattern dc c bs
        if c == ``Option.some then yes ← stmt (ls ++ locals) rhs (ind ++ "  ")
        else no ← stmt locals rhs (ind ++ "  ")
      | none => no ← stmt locals rhs (ind ++ "  ")
    return ind ++ "if (" ++ wrap dc 10 ++ " !== undefined) {\n" ++ yes ++ ind ++ "} else {\n" ++ no ++ ind ++ "}\n"
  let env ← getEnv
  let some (Kind.tagged field pre _) := (findEntry env indName).map (·.kind)
    | throwError "ts_def: {indName} is not a tagged inductive"
  let module := (findEntry env indName).get!.module
  let mut out := ind ++ "switch (" ++ wrap dc 20 ++ "." ++ field ++ ") {\n"
  for (pats, rhs) in alts do
    let mut labels := ""
    let mut ls : List Local := []
    for p in pats do
      match ← patternCtor indName p with
      | some (c, bs) =>
        let tag := pre ++ upperSnake (lastString c)
        useImport module tag false
        labels := labels ++ "case " ++ tag ++ ": "
        let bound ← bindPattern dc c bs
        if ls.isEmpty then ls := bound
        else unless (ls.map (·.code)) == (bound.map (·.code)) do
          throwErrorAt p "ts_def: alternatives must bind the same fields"
      | none => labels := labels ++ "default: "
    let body ← stmt (ls ++ locals) rhs (ind ++ "    ")
    let lines := (body.splitOn "\n").filter (· != "")
    if labels.length > 90 then
      -- Many labels: one per line, then the body.
      let rows := (labels.splitOn ": ").filter (· != "") |>.map (ind ++ "  " ++ · ++ ":\n")
      out := out ++ String.join rows ++ body
    else if lines.length == 1 then
      out := out ++ ind ++ "  " ++ labels ++ lines[0]!.trimLeft ++ "\n"
    else
      out := out ++ ind ++ "  " ++ labels.trimRight ++ " {\n" ++ body ++ ind ++ "  }\n"
  return out ++ ind ++ "}\n"

end

/-! ## Commands -/

def currentFile : CommandElabM String := do
  let f := lith.tsFile.get (← getOptions)
  if f == "" then throwError "ts_def: set_option lith.tsFile \"<dir>/<name>.gen.ts\" first"
  return f

def register (e : Entry) : CommandElabM Unit := modifyEnv fun env => entries.addEntry env e

/-- `ts_const N : T := 47 from "mir/ir/ops.ts"`: a Lean constant equal to an imported TS constant. -/
syntax "ts_const " ident " : " term " := " num " from " str : command
elab_rules : command
  | `(ts_const $n:ident : $ty:term := $v:num from $m:str) => do
    elabCommand (← `(def $n : $ty := $v))
    register ⟨(← getCurrNamespace) ++ n.getId, lastString n.getId, m.getString, .const (toString v.getNat)⟩

/-- `ts_const MTY_UNKNOWN : Int := -4 from "mir/ir/ops.ts"`: a negative constant. -/
syntax "ts_const " ident " : " term " := " "-" num " from " str : command
elab_rules : command
  | `(ts_const $n:ident : $ty:term := - $v:num from $m:str) => do
    elabCommand (← `(def $n : $ty := - $v))
    register ⟨(← getCurrNamespace) ++ n.getId, lastString n.getId, m.getString, .const ("-" ++ toString v.getNat)⟩

/-- `ts_type T => "Spelling<Id>" from "hir/types/types.ts"`: an existing TypeScript type. -/
syntax "ts_type " ident " => " str " from " str : command
elab_rules : command
  | `(ts_type $n:ident => $ts:str from $m:str) => do
    let n ← liftCoreM (realizeGlobalConstNoOverloadWithInfo n)
    register ⟨n, ts.getString, m.getString, .type ((ts.getString.splitOn "Id").length > 1)⟩

/-- `ts_tagged T => "TypeEntry<Id>" by tag "TY_" from "hir/types/types.ts"`. -/
syntax "ts_tagged " ident " => " str " by " ident str " from " str : command
elab_rules : command
  | `(ts_tagged $n:ident => $ts:str by $f:ident $pre:str from $m:str) => do
    let n ← liftCoreM (realizeGlobalConstNoOverloadWithInfo n)
    register ⟨n, ts.getString, m.getString,
      .tagged (lastString f.getId) pre.getString ((ts.getString.splitOn "Id").length > 1)⟩

/-- `ts_strings T`: a nullary inductive whose constructors are string literals. -/
syntax "ts_strings " ident (" => " str " from " str)? : command
elab_rules : command
  | `(ts_strings $n:ident) => do
    let n ← liftCoreM (realizeGlobalConstNoOverloadWithInfo n)
    register ⟨n, lastString n, "", .strings false⟩
  | `(ts_strings $n:ident => $ts:str from $m:str) => do
    let n ← liftCoreM (realizeGlobalConstNoOverloadWithInfo n)
    register ⟨n, ts.getString, m.getString, .strings true⟩

/-- `ts_host f (x : A) : B from "hir/x.ts"`: a host function the proofs treat as an arbitrary
    (opaque) function; generated code imports and calls it. -/
syntax "ts_host " ident Lean.Parser.Command.declSig " from " str : command
elab_rules : command
  | `(ts_host $n:ident $sig:declSig from $m:str) => do
    elabCommand (← `(opaque $n:ident $sig:declSig))
    register ⟨(← getCurrNamespace) ++ n.getId, lastString n.getId, m.getString, .fn⟩

/-- `ts_interface S`: a structure emitted as an exported interface into the current file. -/
syntax "ts_interface " ident : command
elab_rules : command
  | `(ts_interface $n:ident) => do
    let file ← currentFile
    let n ← liftCoreM (realizeGlobalConstNoOverloadWithInfo n)
    let some ctor := (ctorNames (← getEnv) n).head? | throwError "ts_interface: {n} has no constructor"
    let some (_, fields) := ctorFields (← getEnv) ctor | throwError "ts_interface: {n}"
    let ((rows, generic), st) ← (do
        let rows ← fields.mapM fun (f, t) => do
          let t' := t.consumeMData
          let opt := t'.getAppFn.constName? == some ``Option && t'.getAppArgs.size == 1
          return "  readonly " ++ f ++ (if opt then "?: " else ": ") ++ (← tsType t) ++ ";"
        return (rows, (← get).generic) : TM _).run { file }
    let name := lastString n
    let spelled := name ++ (if generic then "<Id>" else "")
    register ⟨n, spelled, file, .iface generic⟩
    let code := "export interface " ++ name ++ (if generic then "<Id extends number>" else "") ++ " {\n" ++
      "\n".intercalate rows.toList ++ "\n}\n"
    let source := ((← getMainModule).components.map lastString |> "/".intercalate) ++ ".lean"
    modifyEnv fun env => exports.addEntry env ⟨file, name, none, code, st.imports, st.checks, source, #[]⟩

def docText (doc : Option (TSyntax ``Lean.Parser.Command.docComment)) : CommandElabM String := do
  let some d := doc | return ""
  let text := (← getDocStringText d).trim
  let lines := text.splitOn "\n" |>.map String.trim
  return if lines.length == 1 then "/** " ++ text ++ " */\n"
    else "/**\n" ++ String.join (lines.map (" * " ++ · ++ "\n")) ++ " */\n"

/-- Parameters (binder name and type) and result type of an elaborated definition. -/
def signature (ty : Expr) : Array (Name × Expr) × Expr :=
  let rec go : Expr → Array (Name × Expr) → Array (Name × Expr) × Expr
    | .forallE n t b _, acc => go b (acc.push (n, t))
    | e, acc => (acc, e)
  go ty #[]

/-! ### Static checks on the elaborated definition

The translator is syntactic, so the few places where Lean and JavaScript differ are rejected on the kernel term:
`Nat` subtraction truncates, `==` on a structure or list is structural, `hasBits` is `(w & f) !== 0` only for a
power of two, and `&&&` is an int32 `&`. -/

/-- A numeral, possibly behind `ts_const` definitions and casts. -/
partial def litValue? (env : Environment) : Nat → Expr → Option Int
  | 0, _ => none
  | k + 1, e =>
    match e.consumeMData with
    | .lit (.natVal n) => some n
    | .const c _ => match env.find? c with
      | some (.defnInfo d) => litValue? env k d.value
      | _ => none
    | e =>
      let args := e.getAppArgs
      match e.getAppFn.constName? with
      | some ``OfNat.ofNat => litValue? env k args[1]!
      | some ``Int.ofNat | some ``Nat.cast | some ``Int.toNat => litValue? env k args.back!
      | some ``Neg.neg => (litValue? env k args.back!).map (- ·)
      | _ => none

/-- Types whose `===` is their Lean `==`: numbers, strings, booleans, string enums, type ids, and `ts_type`s that
spell one of those. -/
partial def scalarType (env : Environment) : Nat → Expr → Bool
  | 0, _ => false
  | k + 1, t =>
    match t.consumeMData.getAppFn.constName? with
    | some ``Nat | some ``Int | some ``Float | some ``Bool | some ``String => true
    | some n =>
      let spelled := (findEntry env n).any fun e =>
        (e.kind matches Kind.strings _) ||
        ((e.kind matches Kind.type _) && ["number", "string", "boolean", "bigint", "Id"].contains e.ts)
      if spelled then true else
        match env.find? n with
        | some (.defnInfo d) => scalarType env k d.value
        | _ => false
    | none => false

partial def checkTerm (env : Environment) (owner : Name) : Expr → Except String Unit
  | e@(.app ..) => do
    let args := e.getAppArgs
    match e.getAppFn.constName? with
    | some ``HSub.hSub =>
      if args[0]!.consumeMData.isConstOf ``Nat then
        throw s!"ts_def {owner}: Nat subtraction truncates at 0 in Lean but not in TypeScript; subtract in Int"
    | some ``BEq.beq | some ``bne | some ``Eq | some ``Ne =>
      unless scalarType env 8 args[0]! do
        throw s!"ts_def {owner}: == on {args[0]!} is structural in Lean but reference equality in TypeScript; compare scalars"
    | some ``HAnd.hAnd =>
      for a in args[4:] do
        if let some v := litValue? env 8 a then
          if v ≥ 2147483648 || v < 0 then throw s!"ts_def {owner}: &&& with a mask outside int32 ({v})"
    | some n =>
      if n.toString.endsWith "hasBits" && args.size == 2 then
        match litValue? env 8 args[1]! with
        | some v => unless v > 0 && v < 2147483648 && (v.toNat &&& (v.toNat - 1)) == 0 do
            throw s!"ts_def {owner}: hasBits needs a power of two below 2^31, got {v}"
        | none => throw s!"ts_def {owner}: hasBits needs a literal flag (a number or a ts_const)"
    | none => pure ()
    e.getAppFn.consumeMData |> checkTerm env owner
    for a in args do checkTerm env owner a
  | .lam _ t b _ | .forallE _ t b _ => do checkTerm env owner t; checkTerm env owner b
  | .letE _ t v b _ => do checkTerm env owner t; checkTerm env owner v; checkTerm env owner b
  | .mdata _ a | .proj _ _ a => checkTerm env owner a
  | _ => pure ()

syntax (docComment)? (&"private ")? "ts_def " ident Lean.Parser.Command.optDeclSig " := " term : command
elab_rules : command
  | `($[$doc?:docComment]? $[private%$priv?]? ts_def $name:ident $sig:optDeclSig := $body:term) => do
    let file ← currentFile
    elabCommand (← `($[$doc?:docComment]? def $name:ident $sig:optDeclSig := $body))
    let model := (← getCurrNamespace) ++ name.getId
    let some info := (← getEnv).find? model | throwError "ts_def: {model} did not elaborate"
    if let some value := info.value? then
      if let .error msg := checkTerm (← getEnv) model value then throwError msg
    let (params, result) := signature info.type
    let tsName := lastString name.getId
    let isPrivate := priv?.isSome
    register ⟨model, tsName, file, if isPrivate then .fnPrivate else .fn⟩
    let plan := if params.isEmpty then none else loopPlan name.getId (params.map (·.1)) body
    let run : TM String := do
      let locals : List Local := params.toList.map fun (n, t) =>
        { name := n, code := lastString n, type? := some t,
          view? := if plan.any (·.views.contains n) then some (lastString n ++ "_off") else none }
      let ps ← params.mapM fun (n, t) => do return lastString n ++ ": " ++ (← tsType t)
      let r ← tsType result
      let keyword := if isPrivate then "function " else "export function "
      if params.isEmpty then
        return (if isPrivate then "const " else "export const ") ++ tsName ++ ": " ++ r ++ " = " ++ (← expr [] body).text ++ ";\n"
      let generic := if (← get).generic then "<Id extends number>" else ""
      let head := keyword ++ tsName ++ generic ++ "(" ++ ", ".intercalate ps.toList ++ "): " ++ r ++ " {\n"
      match plan with
      | none => return head ++ (← stmt locals body "  ") ++ "}\n"
      | some lp =>
        modify fun s => { s with loop? := some lp }
        let offsets := String.join (lp.views.toList.map fun v => "  let " ++ lastString v ++ "_off = 0;\n")
        return head ++ offsets ++ "  for (;;) {\n" ++ (← stmt locals body "    ") ++ "  }\n}\n"
    let (code, st) ← run.run { file }
    let code := (← docText doc?) ++ code
    let source := ((← getMainModule).components.map lastString |> "/".intercalate) ++ ".lean"
    modifyEnv fun env => exports.addEntry env ⟨file, tsName, if isPrivate then none else some model, code, st.imports, st.checks, source, st.helpers⟩

/-! ## Rendering -/

def renderFile (exps : Array Export) (file : String) : String := Id.run do
  let items := exps.filter (·.file == file)
  let mut modules : Array String := #[]
  for e in items do
    for (m, _, _) in e.imports do
      unless modules.contains m do modules := modules.push m
  let mut sources : Array String := #[]
  for e in items do
    unless sources.contains e.source do sources := sources.push e.source
  let mut out := "// Generated by `lake exe lith-formal-gen` from the ts_def definitions in " ++
    ", ".intercalate sources.toList ++ "; edit the Lean source.\n"
  for m in modules.qsort (· < ·) do
    let mut names : Array String := #[]
    for e in items do
      for (m', n, typeOnly) in e.imports do
        let spelled := (if typeOnly then "type " else "") ++ n
        if m' == m && !names.contains spelled && !(typeOnly && names.contains n) then
          names := names.push spelled
    -- A value import also serves type positions.
    let kept := names.filter fun n => !(n.startsWith "type " && names.contains (n.drop 5))
    let line := ", ".intercalate kept.toList
    let from_ := " } from \"" ++ relImport file m ++ "\";\n"
    if line.length > 100 then
      -- Wrap long import lists at ~100 columns.
      let mut rows : Array String := #[]
      let mut row := ""
      for n in kept do
        if row.length + n.length > 96 then rows := rows.push row; row := ""
        row := row ++ (if row.isEmpty then "" else " ") ++ n ++ ","
      rows := rows.push row
      out := out ++ "import {\n" ++ String.join (rows.toList.map ("  " ++ · ++ "\n")) ++ from_.drop 1
    else out := out ++ "import { " ++ line ++ from_
  let mut helpers : Array String := #[]
  for e in items do
    for h in e.helpers do
      unless helpers.contains h do helpers := helpers.push h
  if items.any (fun e => (e.code.splitOn "EMPTY_LIST").length > 1) then
    out := out ++ "\nconst EMPTY_LIST: readonly never[] = Object.freeze([]);\n"
  for h in helpers do
    if let some text := loopHelper h then out := out ++ "\n" ++ text
  out := out ++ "\n" ++ "\n".intercalate (items.toList.map (·.code))
  let mut checks : Array (String × String) := #[]
  for e in items do
    for c in e.checks do
      unless checks.contains c do checks := checks.push c
  if !checks.isEmpty then
    out := out ++ "\n/** tsc rejects any drift between the imported constants and the values the Lean proofs use. */\n" ++
      "type Exactly<A extends B, B> = A;\nexport type LeanConstants = [\n" ++
      String.join (checks.toList.map fun (n, v) => "  Exactly<typeof " ++ n ++ ", " ++ v ++ ">,\n") ++ "];\n"
  return out

/-- Every generated file with its body, as registered while elaborating `ts_def`. -/
syntax "ts_rendered" : term
elab_rules : term
  | `(ts_rendered) => do
    let exps := exports.getState (← getEnv)
    let mut files : Array String := #[]
    for e in exps do
      unless files.contains e.file do files := files.push e.file
    let pairs := files.toList.map fun f => (f, renderFile exps f)
    return toExpr pairs

/-- Names of the registered exports, for `validateExports`. -/
syntax "ts_registered" : term
elab_rules : term
  | `(ts_registered) => do
    return toExpr ((exports.getState (← getEnv)).toList.map (·.name))

/-- Every `export function` in a rendered body must be a registered ts_def. -/
def validateExports (registered : List String) (body : String) : Except String Unit := do
  for part in (body.splitOn "export function ").drop 1 do
    let name := ((part.splitOn "(").head!).splitOn "<" |>.head!
    unless registered.contains name do throw ("unregistered export " ++ name)

end LithFormal.EmitTs
