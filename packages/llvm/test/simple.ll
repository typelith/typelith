; Minimal unit for the seam unit test: a function that calls a runtime entry
declare i32 @lithrt_host_write(ptr, ptr, i64)

@msg = private unnamed_addr constant [13 x i8] c"hello, lith!\0A"

define i32 @main() {
  %status = call i32 @lithrt_host_write(ptr null, i32 1, ptr @msg, i64 13)
  ret i32 0
}
