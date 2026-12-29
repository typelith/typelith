
open LithFormal.EngineHotReload.typeTables LithFormal.Abi in
#guard
  let row : Nat → MetaRow := fun n =>
    ⟨if n == 0 then 0 else TYPE_FLAG_ANONYMOUS, n, n+1,
     fun _ => some (n+2), fun _ => some (n+3), fun _ => some (n+4), fun _ => some (n+5)⟩
  let r : Registry MetaRow := ⟨[row 0], [row 1, row 2]⟩
  let brand := fun flags : BitVec 32 =>
    (flags &&& TYPE_STD_BRAND_MASK) >>> TYPE_STD_BRAND_SHIFT
  let brands : Registry (BitVec 32) := ⟨[0], [(1 : BitVec 32) <<< TYPE_STD_BRAND_SHIFT]⟩
  let read := fun tid (t : Table) => lookup r t.project tid
  lookup brands brand 1 == (.dynamic, some 1) &&
  read 0 .plainObject == (.resident, some (some 0)) &&
    read 1 .plainObject == (.dynamic, some (some 1)) &&
    read 3 .plainObject == (.invalid, none) &&
    ([Table.kind, .preorder, .get "x", .set "x", .has "x", .call "x"].map
      (fun t => (read 2 t).2)) == [some (some 2), some (some 3), some (some 4),
        some (some 5), some (some 6), some (some 7)]
