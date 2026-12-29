; built-in method adapters (no source_filename, like the real thunks unit)

define weak_odr hidden i64 @"lith_cthunk.0000000000000000.default"(ptr %iso) #0 {
  %r = call i64 @"lith_pget.b3451b1e907f5a0e"(ptr %iso, i64 0)
  ret i64 %r
}
