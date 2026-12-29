; mod_aad42e45d52fd285.ll
source_filename = "@lapisui/primitives:src/components/shared.ts"

@"lith_str.mod_aad42e45d52fd285.0" = private unnamed_addr constant { i32, i32, i32, i32, [5 x i8] } { i32 1073741824, i32 1090519041, i32 5, i32 2, [5 x i8] c"onTap" }, align 8

declare i64 @"lithfn_cb11f1de82b8b792"(ptr, i64)
declare i64 @"lith_pget.b3451b1e907f5a0e"(ptr, i64)

define ptr @"lithfn_478bdba0d73d662d"(ptr noalias nonnull %iso, i64 %a0) #0 !dbg !14 {
  %stack3 = alloca [3 x i64], align 8
  %heap = call ptr @lithrt_isolate_heap(ptr %iso)
  %t1 = call i64 @"lith_pget.b3451b1e907f5a0e"(ptr %iso, i64 %a0), !dbg !20
  %t2 = call i64 @"lith_pget.b3451b1e907f5a0e"(ptr %iso, i64 %a0), !dbg !20
  %t3 = call i64 @"lith_phas.b3451b1e907f5a0e"(ptr %iso, i64 %a0), !dbg !20
  call void @"lith_pset.b3451b1e907f5a0e"(ptr %iso, i64 %a0, i64 %t1), !dbg !20
  %t4 = tail call i64 @"lithfn_cb11f1de82b8b792"(ptr %iso, i64 %a0), !dbg !20
  %o = call ptr @lithrt_gc_alloc(ptr %heap, i32 7, i32 4, i32 0), !dbg !20
  %p = call ptr @lithrt_slot_new(ptr %heap, i32 9, i32 0), !dbg !20
  %s = call zeroext i1 @lithrt_string_equals(ptr %heap, ptr %o, ptr %p), !dbg !20
  %c = call i64 @"lith_cg_call"(ptr %iso, i64 %t1, i64 0, ptr null, i32 0), !dbg !20
  %i = call i64 %fp(ptr %iso), !dbg !20
  store i32 1398033152, ptr %stack3, align 8
  %f = or i32 7, 1073741824
  br label %tc.obj.1
tc.obj.1:
  %len = call i32 @lithrt_array_length(ptr %heap, ptr %o), !dbg !20
  %ok = icmp uge i32 %len, 2
  br i1 %ok, label %tuple.next.3, label %tuple.fail.2
tuple.next.3:
  %e0 = call i64 @"lith_cg_array_get"(ptr %heap, ptr %o, double 0.0), !dbg !20
  %q0 = call zeroext i1 @lithrt_value_strict_equals(ptr %heap, i64 %e0, i64 1), !dbg !20
  br i1 %q0, label %tuple.next.4, label %tuple.fail.2
tuple.next.4:
  %e1 = call i64 @"lith_cg_array_get"(ptr %heap, ptr %o, double 1.0), !dbg !20
  %q1 = call zeroext i1 @lithrt_value_strict_equals(ptr %heap, i64 %e1, i64 2), !dbg !20
  br i1 %q1, label %tuple.ok.5, label %tuple.fail.2
tuple.ok.5:
  br label %tuple.done.6
tuple.fail.2:
  %q2 = call zeroext i1 @lithrt_value_strict_equals(ptr %heap, i64 %a0, i64 3), !dbg !20
  br label %tuple.done.6
tuple.done.6:
  ret ptr %o
}

define ptr @"lithfn_e9ef3c8cdf92c460"(ptr noalias nonnull %iso) #0 !dbg !15 {
  %t = call i64 @"lith_pget.b3451b1e907f5a0e"(ptr %iso, i64 0), !dbg !21
  ret ptr null
}

!llvm.dbg.cu = !{!8}
!8 = distinct !DICompileUnit(language: DW_LANG_C11, file: !9, producer: "lith", isOptimized: true, runtimeVersion: 0, emissionKind: FullDebug)
!9 = !DIFile(filename: "src/components/shared.ts", directory: "@lapisui/primitives")
!10 = !DISubroutineType(types: !13)
!13 = !{}
!14 = distinct !DISubprogram(name: "part", linkageName: "lithfn_478bdba0d73d662d", scope: !9, file: !9, line: 10, type: !10, scopeLine: 10, spFlags: DISPFlagDefinition | DISPFlagOptimized, unit: !8)
!15 = distinct !DISubprogram(name: "mergeStyle", linkageName: "lithfn_e9ef3c8cdf92c460", scope: !9, file: !9, line: 40, type: !10, scopeLine: 40, spFlags: DISPFlagDefinition | DISPFlagOptimized, unit: !8)
!20 = !DILocation(line: 11, column: 3, scope: !14)
!21 = !DILocation(line: 41, column: 3, scope: !15)
