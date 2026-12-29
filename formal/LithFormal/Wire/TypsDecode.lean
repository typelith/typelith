namespace LithFormal.Wire

/-- Entry operands retain their wire bits (including signed and floating payloads).
Type IDs are one-based. String IDs refer to the embedded WTF-8 bytes or SEC_STRINGS. -/
structure Entry where
  tag : UInt32
  operands : Array UInt32
  deriving Repr, BEq

structure Section where
  entries : Array Entry
  strings : Option (Array ByteArray)

private structure Cursor where
  words : Array UInt32
  pos : Nat := 0

private abbrev Reader := StateT Cursor (Except String)

private def takeWords (n : Nat) : Reader (Array UInt32) := do
  let c ← get
  if c.pos + n > c.words.size then throw "truncated TYPS"
  set { c with pos := c.pos + n }
  return c.words.extract c.pos (c.pos + n)

private def word : Reader Nat := do
  let c ← get
  let some v := c.words[c.pos]? | throw "truncated TYPS"
  set { c with pos := c.pos + 1 }
  return v.toNat

private def skip (n : Nat) : Reader Unit := do
  let c ← get
  if c.pos + n > c.words.size then throw "truncated TYPS entry"
  set { c with pos := c.pos + n }

private def counted (stride : Nat) : Reader Unit := do
  skip ((← word) * stride)

private def signatures : Reader Unit := do
  for _ in [:← word] do
    counted 4 -- type parameters
    counted 3 -- parameters
    skip 2    -- return type + thisType

private def literal (kind : Nat) : Reader Unit := do
  match kind with
  | 1 | 3 | 4 => skip 1
  | 2 => skip 2
  | _ => throw "unknown literal kind"

private def entry : Reader Entry := do
  let tag ← word
  let start := (← get).pos
  match tag with
  | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 => pure ()
  | 11 | 14 | 26 | 28 => skip 1
  | 12 => literal (← word)
  | 13 => skip 1; counted 2
  | 15 | 17 =>
    skip 1
    counted 1
    if tag == 17 then skip 1
  | 16 =>
    let flags ← word
    let indices ← word
    if indices &&& 1 != 0 then skip 1
    if indices &&& 4 != 0 then skip 1
    counted 4
    signatures
    if flags &&& 2 != 0 then signatures
  | 18 =>
    skip 1
    if (← word) &&& 2 != 0 then skip 1
  | 19 => skip 1; counted 3
  | 20 => signatures
  | 21 | 22 => counted 1
  | 23 => skip 5
  | 24 =>
    let op ← word
    skip 1 -- resolved
    match op with
    | 5 => skip 1
    | 2 => skip 2
    | _ => throw "unknown delayed op"
  | 25 =>
    skip 2
    for _ in [:← word] do
      skip 1
      let kind ← word
      if kind != 1 && kind != 2 then throw "unknown enum literal kind"
      literal kind
  | _ => throw "unknown type tag"
  let c ← get
  return ⟨tag.toUInt32, c.words.extract start c.pos⟩

private def finish : Reader Unit := do
  let c ← get
  if c.words.size != c.pos then throw "trailing TYPS words"

private def entries (count : Nat) : Reader (Array Entry) := do
  let mut result := #[]
  for _ in [:count] do result := result.push (← entry)
  finish
  return result

private def readSection : Reader Section := do
  unless (← word) == 0x53505954 do throw "invalid TYPS magic"
  let flags ← word
  unless flags ≤ 1 do throw "unknown TYPS flags"
  let count ← word
  let payload ← takeWords (← word)
  let rows ← liftM ((entries count).run' ⟨payload, 0⟩)
  let mut strings := none
  if flags == 1 then
    let n ← word
    if n == 0 then throw "missing empty string"
    let mut table := #[ByteArray.empty]
    for _ in [1:n] do
      let len ← word
      let packed ← takeWords ((len + 3) / 4)
      let mut bytes := ByteArray.empty
      for i in [:len] do
        bytes := bytes.push ((packed[i / 4]! >>> ((i % 4 * 8).toUInt32)).toUInt8)
      table := table.push bytes
    strings := some table
  finish
  return ⟨rows, strings⟩

def decodeWords (words : Array UInt32) : Except String Section :=
  readSection.run' ⟨words, 0⟩

def decode (bytes : ByteArray) : Except String Section := do
  if bytes.size % 4 != 0 then throw "unaligned TYPS section"
  let mut words := #[]
  for i in [:bytes.size / 4] do
    let mut w : UInt32 := 0
    for j in [:4] do
      w := w ||| (bytes[4*i+j]!.toUInt32 <<< (8*j).toUInt32)
    words := words.push w
  decodeWords words

end LithFormal.Wire
