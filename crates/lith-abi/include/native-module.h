// ---- the entries of a native module ----
//
//   LITH_MODULE is the prefix of the symbols, for example lithapp_quickjs_.
//
//   LITH_EXPORT(number, evaluate, (number, engine), (string, code)) { … }     can run TypeScript, allocate and throw
//   LITH_FAST(void, push_number, (number, engine), (number, value)) { … }     must do none of it; costs what a C call costs
//
// Types: number (double), boolean (bool), string and callback (LithValue), and in a LITH_EXPORT bytes (LithBytes: a Uint8Array, valid until
// the entry allocates or calls TypeScript); as a result number, boolean, string, void and optional_string.
// callback is a function (value: number) => void. `isolate` is a name in the body of a LITH_EXPORT. At most 5 parameters.
//
// This text is also what declares the module to TypeScript: compiled with LITH_MANIFEST, the preprocessor writes a row for
// each entry, which native_rows.rs reads. The names there are in camelCase.

static inline void *lith_pointer(LithValue v) { return (void *)(uintptr_t)v; }
static inline double lith_number(LithValue v) { double d; v -= LITH_DOUBLE_OFFSET; memcpy(&d, &v, sizeof d); return d; }
static inline LithValue lith_value(double d) { LithValue v; memcpy(&v, &d, sizeof v); return v + LITH_DOUBLE_OFFSET; }

typedef struct { uint8_t *data; size_t length; } LithBytes;
// The argument is three values: the storage, the offset and the length, which the caller has checked
static inline LithBytes lith_bytes(const LithValue *at) {
  LithBytes b = { LITH_FIELD(uint8_t *, lith_pointer(at[0]), BytesObject, data) + (size_t)lith_number(at[1]), (size_t)lith_number(at[2]) };
  return b;
}

#define LITH_C_void void
#define LITH_C_number double
#define LITH_C_boolean bool
#define LITH_C_string LithValue
#define LITH_C_bytes LithBytes
#define LITH_C_callback LithValue
#define LITH_C_optional_string LithValue

#define LITH_FROM_number(at) lith_number(*(at))
#define LITH_FROM_boolean(at) (*(at) == LITH_VAL_TRUE)
#define LITH_FROM_string(at) (*(at))
#define LITH_FROM_bytes(at) lith_bytes(at)
#define LITH_FROM_callback(at) (*(at))

// How many values an argument is
#define LITH_WIDTH_number 1
#define LITH_WIDTH_boolean 1
#define LITH_WIDTH_string 1
#define LITH_WIDTH_bytes 3
#define LITH_WIDTH_callback 1

#define LITH_TO_void(call) (call, LITH_VAL_UNDEFINED)
#define LITH_TO_number(call) lith_value(call)
#define LITH_TO_boolean(call) ((call) ? LITH_VAL_TRUE : LITH_VAL_FALSE)
#define LITH_TO_string(call) (call)
#define LITH_TO_optional_string(call) (call)

#define LITH_CAT_(a, b) a##b
#define LITH_CAT(a, b) LITH_CAT_(a, b)
#define LITH_PARAM_(type, name) LITH_C_##type name
#define LITH_ROW_PARAM_(type, name) type name
#define LITH_FROM_AT_(type, name) LITH_FROM_##type
#define LITH_WIDTH_AT_(type, name) LITH_WIDTH_##type
#define LITH_COUNT_(a1, a2, a3, a4, a5, n, ...) n
#define LITH_COUNT(...) LITH_COUNT_(__VA_ARGS__, 5, 4, 3, 2, 1, 0)
#define LITH_PARAMS_1(p1) LITH_PARAM_ p1
#define LITH_ARGS_1(p1) LITH_FROM_AT_ p1(args)
#define LITH_ROW_PARAMS_1(p1) LITH_ROW_PARAM_ p1
#define LITH_PARAMS_2(p1, p2) LITH_PARAM_ p1, LITH_PARAM_ p2
#define LITH_ARGS_2(p1, p2) LITH_FROM_AT_ p1(args), LITH_FROM_AT_ p2(args + LITH_WIDTH_AT_ p1)
#define LITH_ROW_PARAMS_2(p1, p2) LITH_ROW_PARAM_ p1, LITH_ROW_PARAM_ p2
#define LITH_PARAMS_3(p1, p2, p3) LITH_PARAM_ p1, LITH_PARAM_ p2, LITH_PARAM_ p3
#define LITH_ARGS_3(p1, p2, p3) LITH_FROM_AT_ p1(args), LITH_FROM_AT_ p2(args + LITH_WIDTH_AT_ p1), LITH_FROM_AT_ p3(args + LITH_WIDTH_AT_ p1 + LITH_WIDTH_AT_ p2)
#define LITH_ROW_PARAMS_3(p1, p2, p3) LITH_ROW_PARAM_ p1, LITH_ROW_PARAM_ p2, LITH_ROW_PARAM_ p3
#define LITH_PARAMS_4(p1, p2, p3, p4) LITH_PARAM_ p1, LITH_PARAM_ p2, LITH_PARAM_ p3, LITH_PARAM_ p4
#define LITH_ARGS_4(p1, p2, p3, p4) LITH_FROM_AT_ p1(args), LITH_FROM_AT_ p2(args + LITH_WIDTH_AT_ p1), LITH_FROM_AT_ p3(args + LITH_WIDTH_AT_ p1 + LITH_WIDTH_AT_ p2), LITH_FROM_AT_ p4(args + LITH_WIDTH_AT_ p1 + LITH_WIDTH_AT_ p2 + LITH_WIDTH_AT_ p3)
#define LITH_ROW_PARAMS_4(p1, p2, p3, p4) LITH_ROW_PARAM_ p1, LITH_ROW_PARAM_ p2, LITH_ROW_PARAM_ p3, LITH_ROW_PARAM_ p4
#define LITH_PARAMS_5(p1, p2, p3, p4, p5) LITH_PARAM_ p1, LITH_PARAM_ p2, LITH_PARAM_ p3, LITH_PARAM_ p4, LITH_PARAM_ p5
#define LITH_ARGS_5(p1, p2, p3, p4, p5) LITH_FROM_AT_ p1(args), LITH_FROM_AT_ p2(args + LITH_WIDTH_AT_ p1), LITH_FROM_AT_ p3(args + LITH_WIDTH_AT_ p1 + LITH_WIDTH_AT_ p2), LITH_FROM_AT_ p4(args + LITH_WIDTH_AT_ p1 + LITH_WIDTH_AT_ p2 + LITH_WIDTH_AT_ p3), LITH_FROM_AT_ p5(args + LITH_WIDTH_AT_ p1 + LITH_WIDTH_AT_ p2 + LITH_WIDTH_AT_ p3 + LITH_WIDTH_AT_ p4)
#define LITH_ROW_PARAMS_5(p1, p2, p3, p4, p5) LITH_ROW_PARAM_ p1, LITH_ROW_PARAM_ p2, LITH_ROW_PARAM_ p3, LITH_ROW_PARAM_ p4, LITH_ROW_PARAM_ p5
#define LITH_EACH_(what, n) LITH_CAT(what, n)

#ifndef LITH_MANIFEST
#define LITH_FAST(result, name, ...) \
  LITH_C_##result LITH_CAT(LITH_MODULE, name)(uint8_t *failed, LITH_EACH_(LITH_PARAMS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__)); \
  LITH_C_##result LITH_CAT(LITH_MODULE, name)(uint8_t *failed, LITH_EACH_(LITH_PARAMS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__))
#define LITH_EXPORT(result, name, ...) \
  static LITH_C_##result lith_entry_##name(void *isolate, LITH_EACH_(LITH_PARAMS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__)); \
  uint32_t LITH_CAT(LITH_MODULE, name)(void *isolate, const LithValue *args, uint32_t argc, LithValue *out); \
  uint32_t LITH_CAT(LITH_MODULE, name)(void *isolate, const LithValue *args, uint32_t argc, LithValue *out) { \
    (void)argc; \
    *out = LITH_TO_##result(lith_entry_##name(isolate, LITH_EACH_(LITH_ARGS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__))); \
    return LITH_STATUS_OK; \
  } \
  static LITH_C_##result lith_entry_##name(void *isolate, LITH_EACH_(LITH_PARAMS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__))
#else
#define LITH_FAST(result, name, ...) LITH_ROW fast result name (LITH_EACH_(LITH_ROW_PARAMS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__)) LITH_ROW_END LITH_CAT(LITH_MODULE, name) ;
#define LITH_EXPORT(result, name, ...) LITH_ROW export result name (LITH_EACH_(LITH_ROW_PARAMS_, LITH_COUNT(__VA_ARGS__))(__VA_ARGS__)) LITH_ROW_END LITH_CAT(LITH_MODULE, name) ;
#endif
