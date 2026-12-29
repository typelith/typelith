
open LithFormal.EngineValueOpt LithFormal.Abi in
#guard
  let run := List.foldl (step (fun tid k => tid == 1 && k == "a") 1) allocate
  let s := run [("a", .slot VAL_TRUE), ("a", .delete), ("a", .ext VAL_UNDEFINED),
                ("b", .put VAL_UNDEFINED)]
  run [("a", .slot VAL_TRUE), ("a", .ext VAL_UNDEFINED)] "a" == ⟨VAL_TRUE, none⟩ &&
  s "a" == ⟨VAL_HOLE, none⟩ && s "b" == ⟨VAL_HOLE, some VAL_UNDEFINED⟩ &&
    applyWrite true (s "a") (.put VAL_FALSE) == ⟨VAL_FALSE, none⟩
