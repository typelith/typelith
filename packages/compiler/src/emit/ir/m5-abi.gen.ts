// lith-formal sha256 101221278ef398dffd68cb722268d29b67e5794cf394514175128cfb52c84e61
// Generated from LithFormal/AbiSpec.lean; edit the specification.
export const ABI_BOUNDARY_V1: readonly (readonly string[])[] = [
  ["AbiManifestV1", "1"],
  ["ParamRole", "arg", "isolate", "heap", "birth", "out"],
  ["EscapeMode", "capture", "nocapture", "returns"],
  ["OwnershipMode", "borrow", "consume_linear", "shared_retain"],
  ["AbiReturn.convention", "direct", "status_out", "value_exc_sentinel", "nullable_ptr"],
  ["records.projection", "object", "class"],
  ["entry", "lithrt_shared_new", "SharedBlockHandle", "", "direct"],
  ["param", "lithrt_shared_new", "length", "usize", "arg", "capture", "borrow"],
  ["param", "lithrt_shared_new", "data", "RawPtr", "arg", "nocapture", "borrow"],
  ["entry", "lithrt_shared_acquire", "SharedBlockHandle", "", "direct"],
  ["param", "lithrt_shared_acquire", "heap", "HeapPtr", "heap", "capture", "borrow"],
  ["param", "lithrt_shared_acquire", "value", "Value", "arg", "nocapture", "borrow"],
  ["param", "lithrt_shared_acquire", "data", "RawPtr", "arg", "nocapture", "borrow"],
  ["param", "lithrt_shared_acquire", "length", "RawPtr", "arg", "nocapture", "borrow"],
  ["entry", "lithrt_shared_retain", "SharedBlockHandle", "", "direct"],
  ["param", "lithrt_shared_retain", "block", "SharedBlockHandle", "arg", "capture", "shared_retain"],
  ["entry", "lithrt_shared_release", "void", "", "direct"],
  ["param", "lithrt_shared_release", "block", "SharedBlockHandle", "arg", "capture", "consume_linear"],
  ["entry", "lithrt_bytes_from_shared", "ObjectPtr", "BytesObject", "nullable_ptr"],
  ["param", "lithrt_bytes_from_shared", "heap", "HeapPtr", "heap", "capture", "borrow"],
  ["param", "lithrt_bytes_from_shared", "block", "SharedBlockHandle", "arg", "capture", "shared_retain"],
  ["param", "lithrt_bytes_from_shared", "birth", "u32", "birth", "capture", "borrow"],
  ["RecordOut", "bool", "1", "borrow"],
  ["RecordOut", "u32", "4", "borrow"],
  ["RecordOut", "i64", "8", "borrow"],
  ["RecordOut", "f64", "8", "borrow"],
  ["RecordOut", "LithString", "8", "consume_linear"],
  ["RecordOut", "OwnedBytes", "8", "consume_linear"],
];
export const JS_FLOAT = { 32: "f32", 64: "f64" } as const;
export const TYPE_NONE = 0;
export const TYPE_ASCII_STRING = 1;
export const TYPE_UTF16_STRING = 2;
export const TYPE_UTF8_STRING = 3;
export const TYPE_VALUE_ARRAY = 4;
export const TYPE_NUMBER_ARRAY = 5;
export const TYPE_BOXED_I32 = 6;
export const TYPE_CAPTURED_VALUE = 12;
export const TYPE_ARRAY_STORAGE = 13;
export const TYPE_CAPTURED_SCALAR = 14;
export const TYPE_BOXED_I64 = 14;
export const HF_READ_ONLY = 16777216;
export const HF_HAS_WEAK = 33554432;
export const HF_LARGE_BLOCK = 67108864;
export const HF_SHARED_ASCII = 134217728;
export const HF_IN_ZCT = 268435456;
export const HF_NUMBERED = 536870912;
export const HF_STATIC = 1073741824;
export const OBJECT_EXT_SLOT = 0;
export const OBJECT_FIRST_FIELD = 1;
export const VAL_NULL: bigint = 0n;
export const VAL_UNDEFINED: bigint = 1n;
export const VAL_FALSE: bigint = 2n;
export const VAL_TRUE: bigint = 3n;
export const VAL_EXCEPTION: bigint = 4n;
export const VAL_HOLE: bigint = 5n;
export const HEAP_REF_MIN: bigint = 4096n;
export const DOUBLE_OFFSET: bigint = 562949953421312n;
export const CANONICAL_NAN: bigint = 9221120237041090560n;
export const F32_CANONICAL_NAN = 2143289344;
export const VAL32_TAG_MASK = 3;
export const VAL32_SMI_TAG = 2;
export const VAL32_FLOAT_TAG = 1;
export const VAL32_SMI_SHIFT = 2;
export const EXCEPTION_F64_BITS: bigint = 9219113275041447937n;
export const TYPE_ID_MASK = 16777215;
export const IMMORTAL_COUNT = 1073741824;
export const ARRAY_EMPTY_INLINE_CAP = 3;
export const ARRAY_INLINE_MAX = 32;
export const TYPE_OPAQUE = 16;
export const TYPE_MAP = 17;
export const TYPE_SET = 18;
export const TYPE_RECORD = 19;
export const TYPE_BIGINT = 20;
export const TYPE_FIRST_GENERATED = 21;
export const TYPE_BYTES = 15;
export const BIRTH_REGISTER_ZCT = 0;
export const BIRTH_SKIP_ZCT = 1;
export const COLLECT_ZERO_COUNT = 0;
export const COLLECT_FULL = 2;
export const MEMBER_READONLY = 1;
export const MEMBER_METHOD = 2;
export const MEMBER_GETTER = 4;
export const MEMBER_SETTER = 8;
export const TABLE_KIND_DEFAULT = 17;
export const TABLE_KIND_SET = 18;
export const STATUS_ABORTED = 3;
export const BYTES_DETACHED = 3;
export const OWN_ABSENT = 0;
export const OWN_DATA = 1;
export const OWN_GETTER = 2;
export const OWN_SETTER = 4;
export const OWN_NOT_OBJECT = 8;
export const OWN_INHERITED = 16;
export const ATOMIC_STORE = 0;
export const ATOMIC_ADD = 1;
export const ATOMIC_SUB = 2;
export const ATOMIC_AND = 3;
export const ATOMIC_OR = 4;
export const ATOMIC_XOR = 5;
export const ATOMIC_EXCHANGE = 6;
export const PORT_ONCE = 1;
export const PORT_KEEP_ALIVE = 2;
export const MESSAGE_PORT = 1;
export const MESSAGE_ERROR_PORT = 2;
export const SIGNAL_PORT = 3;
export const IDLE_PORT = 5;
export const FIRST_DYNAMIC_PORT = 64;
export const MEMBER_REFLECT = 16;
export const MEMBER_NON_ENUMERABLE = 32;
export const MEMBER_STDLIB_GLOBAL = 64;
export const MEMBER_NON_CONFIGURABLE = 128;
export const MEMBER_HIDDEN = 256;
export const MEMBER_GLOBAL = 512;
export const MEMBER_INHERITED = 1024;
export const TYPE_FLAG_ANONYMOUS = 1;
export const TYPE_FLAG_INHERITED_SLOTS = 2;
export const TYPE_STD_BRAND_SHIFT = 2;
export const TYPE_STD_BRAND_MASK = 60;
export const FUNCTION_OWN_PROTOTYPE = 8;
export const FUNCTION_CLASS = 16;
export const TYPE_NATIVE_FUNCTION = 16777214;
export const NATIVE_SEND = 1;
export const BIGINT_HEAP_TAG: bigint = 1n;
export const BIGINT_OP_ADD = 0;
export const BIGINT_OP_SUB = 1;
export const BIGINT_OP_MUL = 2;
export const BIGINT_OP_DIV = 3;
export const BIGINT_OP_REM = 4;
export const BIGINT_OP_POW = 5;
export const BIGINT_OP_AND = 6;
export const BIGINT_OP_OR = 7;
export const BIGINT_OP_XOR = 8;
export const BIGINT_OP_SHL = 9;
export const BIGINT_OP_SAR = 10;
export const BIGINT_OP_NEG = 0;
export const BIGINT_OP_NOT = 1;
export const BIGINT_MAX_BITS: bigint = 1073741824n;
export const STATUS_OK = 0;
export const STATUS_EXCEPTION = 1;
export const STATUS_DONE = 2;
export const STATUS_CANCELLED = 3;
export const STATUS_OVERFLOW = 4;
export const STATUS_CLOSED = 5;
export const STATUS_INVALID_ARGUMENT = 6;
export const STATUS_OUT_OF_MEMORY = 7;
export const STATUS_DATA_CLONE_ERROR = 8;
export const REFERENCE_SCOPE_CURRENT = 0;
export const REFERENCE_SCOPE_CLOSED = 1;
export const REFERENCE_SCOPE_FOREIGN = 2;
export const INSPECT_TSX = 1;
export const INSPECT_COROUTINE = 2;
export const INSPECT_RAISED = 2147483648;
export const INSPECT_CHAINS = 1;
export const INSPECT_STATEMENTS = 2;
export const HOT_MAGIC: bigint = 3554553177771886924n;
export const HOT_COMMIT: bigint = 2n;
export const MAIN_ISOLATE_ONLY: bigint = 1n;
export const SEG_EH_FRAME = 8;
export const SEG_DWARF = 16;
export const HOT_APPLIED: bigint = 0n;
export const HOT_RESTART_ISOLATES: bigint = 1n;
export const HOT_ABORTED_TYPES: bigint = 2n;
export const HOT_ABORTED_IMAGE: bigint = 3n;
export const HOT_ABORTED_INIT: bigint = 4n;
export const STD_TYPED_ARRAY_BUFFER_SLOT = 1;
export const STD_TYPED_ARRAY_OFFSET_SLOT = 3;
export const STD_TYPED_ARRAY_LENGTH_SLOT = 4;
export const STD_BUFFER_STATE_SLOT = 1;
export const STD_BUFFER_STATE_TOKEN_SLOT = 1;
export const STACK_SENTINEL = 1398033152;
export const STD_BRAND_TYPED_ARRAY = 1;
export const STD_BRAND_DATE = 2;
export const STD_BRAND_REGEXP = 3;
export const STD_BRAND_PROMISE = 4;
export const STD_BRAND_WEAK_MAP = 5;
export const STD_BRAND_WEAK_REF = 6;
export const STD_BRAND_FINALIZATION_REGISTRY = 7;
export const STD_BRAND_ARRAY_BUFFER = 8;
export const STD_BRAND_MAP = 9;
export const STD_BRAND_SET = 10;
export const STD_BRAND_WEAK_SET = 11;
export const STD_BRAND_SHARED_ARRAY_BUFFER = 12;
export const STD_BRAND_DATA_VIEW = 13;
export const STD_BRAND_STD_STATE = 14;
export const STD_BRAND_ERROR = 15;
export const RUNTIME_SYMBOL_SIZE = 24;
export const OFF_RUNTIME_SYMBOL_NAME = 0;
export const OFF_RUNTIME_SYMBOL_NAME_LEN = 8;
export const OFF_RUNTIME_SYMBOL_ADDRESS = 16;
export const RUNTIME_SYMBOLS_SIZE = 24;
export const OFF_RUNTIME_SYMBOLS_COUNT = 0;
export const OFF_RUNTIME_SYMBOLS_ROWS = 8;
export const OFF_RUNTIME_SYMBOLS_PLATFORM = 16;
export const OFF_TYPE_AND_FLAGS = 4;
export const OFF_SLOTS = 8;
export const OFF_ARRAY_LENGTH = 8;
export const OFF_STRING_LENGTH = 8;
export const OFF_ARRAY_DATA = 16;
export const OFF_CLOSURE_CODE = 8;
export const OFF_CLOSURE_EXT = 16;
export const OFF_CLOSURE_SLOTS = 24;
export const OFF_BOX_VALUE = 8;
export const OFF_ISOLATE_STACK_LIMIT = 8;
export const OFF_ISOLATE_IMAGES = 16;
export const OFF_ISOLATE_HEAP = 24;
export const OFF_BYTES_DATA = 8;
export const OFF_BYTES_LENGTH = 16;
export const OFF_HOT_SYMBOL_NAME_LEN = 8;
export const OFF_HOT_SYMBOL_ADDRESS = 16;
export const HOT_SYMBOL_SIZE = 24;
export const OFF_HOT_TABLE_SYMBOLS = 8;
export const HOT_TABLE_SIZE = 16;
export const OFF_IDLE_ISOLATES = 8;
export const OFF_INSPECT_FRAME_FUNCTION = 8;
export const OFF_INSPECT_FRAME_COROUTINE = 16;
export const OFF_INSPECT_FRAME_DETAIL = 24;
export const OFF_INSPECT_FRAME_SITE = 28;
export const INSPECT_FRAME_SIZE = 32;
export const OFF_INSPECT_TOP = 8;
export const IDLE_CONTEXT_SIZE = 16;
export const CLOSURE_PREFIX_SLOTS = 2;
export const BIGINT_PREFIX_SLOTS = 1;
export const SLOT_KIND_VALUE = 0;
export const SLOT_KIND_FLOAT64 = 1;
export const SLOT_KIND_BOOLEAN = 2;
export const SLOT_KIND_INT32 = 3;
export const SLOT_KIND_NONE = 4;
export const OBJECT_KIND_BUILTIN = 0;
export const OBJECT_KIND_OBJECT = 1;
export const OBJECT_KIND_CLOSURE = 3;
export const OBJECT_KIND_GLOBALS = 4;
export const OBJECT_KIND_NATIVE = 5;
export const LL_OBJECT_HEADER = "{ i32, i32 }";
export const LL_SLOT_OBJECT = "{ { i32, i32 }, [0 x i64] }";
export const LL_CLOSURE_OBJECT = "{ { i32, i32 }, ptr, i64, [0 x i64] }";
export const LL_STRING_HEADER = "{ { i32, i32 }, i32, i32 }";
export const STRING_HEADER_HASH_FIELD = 2;
export const LL_ASCII_STRING = "{ { { i32, i32 }, i32, i32 }, [0 x i8] }";
export const ASCII_STRING_BYTES_FIELD = 1;
export const LL_UTF16_STRING = "{ { { i32, i32 }, i32, i32 }, [0 x i16] }";
export const UTF16_STRING_UNITS_FIELD = 1;
export const LL_UTF8_STRING = "{ { { i32, i32 }, i32, i32 }, i32, i32, ptr, [0 x i8] }";
export const LL_EXTERNAL_BYTES = "{ ptr, i64, ptr, ptr }";
export const LL_BYTES_OBJECT = "{ { i32, i32 }, ptr, i64, { i32, [4 x i64] } }";
export const BYTES_OBJECT_SOURCE_FIELD = 3;
export const LL_ARRAY_OBJECT = "{ { i32, i32 }, i32, i32, ptr, ptr, i64 }";
export const ARRAY_OBJECT_CAPACITY_FIELD = 2;
export const LL_TABLE_ENTRY = "{ i64, i64 }";
export const LL_TABLE_OBJECT = "{ { i32, i32 }, i64, ptr, i32, i32, i32, i32, [4 x i64], ptr, i64, i32 }";
export const LL_TABLE_CURSOR = "{ i64, i32, i32 }";
export const LL_CAPTURED_VALUE_OBJECT = "{ { i32, i32 }, i64 }";
export const LL_CAPTURED_SCALAR_OBJECT = "{ { i32, i32 }, i64 }";
export const LL_BIG_INT_OBJECT = "{ { i32, i32 }, i32, i32, [0 x i64] }";
export const LL_MEMBER_INFO = "{ ptr, i32, i32, ptr, ptr, i64, ptr, ptr }";
export const MEMBER_INFO_VALUE_FIELD = 5;
export const MEMBER_INFO_GETTER_FIELD = 6;
export const MEMBER_INFO_SETTER_FIELD = 7;
export const LL_METHOD_INFO = "{ ptr }";
export const LL_FUNCTION_INFO = "{ ptr, i32, i32 }";
export const FUNCTION_INFO_LENGTH_FIELD = 1;
export const LL_TYPE_INFO = "{ i32, i32, i32, ptr, ptr, i32, i32, i32, i32, ptr, ptr, ptr, ptr }";
export const TYPE_INFO_KIND_FIELD = 0;
export const TYPE_INFO_FLAGS_FIELD = 1;
export const TYPE_INFO_PREORDER_FIELD = 5;
export const TYPE_INFO_NATIVE_NAME_FIELD = 12;
export const LL_ENTRY_INFO = "{ ptr, i32 }";
export const LL_PROGRAM_INFO = "{ i64, ptr, i32, i32, ptr, ptr }";
export const LL_MESSAGE = "{ i64, i32, { i32, [4 x i64] } }";
export const LL_ISOLATE = "{ ptr, i64, ptr, {}, [0 x i8], {} }";
export const LL_NATIVE_OBJECT = "{ { i32, i32 }, ptr }";
export const LL_NATIVE_V_TABLE = "{ ptr, ptr, i64, i64, i64, i64, i32, ptr, ptr, ptr }";
export const LL_HOT_SYMBOL = "{ ptr, i64, ptr }";
export const LL_HOT_TABLE = "{ i64, ptr }";
export const LL_IDLE_CONTEXT = "{ ptr, ptr }";
export const LL_RUNTIME_SYMBOL = "{ ptr, i64, ptr }";
export const LL_RUNTIME_SYMBOLS = "{ i64, ptr, ptr }";
export const LL_INSPECT_FUNCTION = "{ ptr, ptr, ptr, i32, i32, i32, i32, i32 }";
export const LL_INSPECT_FRAME = "{ ptr, ptr, i64, i32, i32 }";
export const LL_INSPECT_THREAD = "{ i8, ptr }";
export const ABI32 = {
  VAL_NULL: 0,
  VAL_UNDEFINED: 4,
  VAL_FALSE: 8,
  VAL_TRUE: 12,
  VAL_EXCEPTION: 16,
  VAL_HOLE: 20,
  RUNTIME_SYMBOL_SIZE: 24,
  OFF_RUNTIME_SYMBOL_NAME: 0,
  OFF_RUNTIME_SYMBOL_NAME_LEN: 8,
  OFF_RUNTIME_SYMBOL_ADDRESS: 16,
  RUNTIME_SYMBOLS_SIZE: 16,
  OFF_RUNTIME_SYMBOLS_COUNT: 0,
  OFF_RUNTIME_SYMBOLS_ROWS: 8,
  OFF_RUNTIME_SYMBOLS_PLATFORM: 12,
  OFF_TYPE_AND_FLAGS: 4,
  OFF_SLOTS: 8,
  OFF_ARRAY_LENGTH: 8,
  OFF_STRING_LENGTH: 8,
  OFF_ARRAY_DATA: 16,
  OFF_CLOSURE_CODE: 8,
  OFF_CLOSURE_EXT: 12,
  OFF_CLOSURE_SLOTS: 16,
  OFF_BOX_VALUE: 8,
  OFF_ISOLATE_STACK_LIMIT: 4,
  OFF_ISOLATE_IMAGES: 8,
  OFF_ISOLATE_HEAP: 12,
  OFF_BYTES_DATA: 8,
  OFF_BYTES_LENGTH: 12,
  OFF_HOT_SYMBOL_NAME_LEN: 8,
  OFF_HOT_SYMBOL_ADDRESS: 16,
  HOT_SYMBOL_SIZE: 24,
  OFF_HOT_TABLE_SYMBOLS: 8,
  HOT_TABLE_SIZE: 16,
  OFF_IDLE_ISOLATES: 4,
  OFF_INSPECT_FRAME_FUNCTION: 4,
  OFF_INSPECT_FRAME_COROUTINE: 8,
  OFF_INSPECT_FRAME_DETAIL: 12,
  OFF_INSPECT_FRAME_SITE: 16,
  INSPECT_FRAME_SIZE: 20,
  OFF_INSPECT_TOP: 4,
  IDLE_CONTEXT_SIZE: 8,
  CLOSURE_PREFIX_SLOTS: 2,
  BIGINT_PREFIX_SLOTS: 2,
  LL_OBJECT_HEADER: "{ i32, i32 }",
  LL_SLOT_OBJECT: "{ { i32, i32 }, [0 x i32] }",
  LL_CLOSURE_OBJECT: "{ { i32, i32 }, ptr, i32, [0 x i32] }",
  LL_STRING_HEADER: "{ { i32, i32 }, i32, i32 }",
  LL_ASCII_STRING: "{ { { i32, i32 }, i32, i32 }, [0 x i8] }",
  LL_UTF16_STRING: "{ { { i32, i32 }, i32, i32 }, [0 x i16] }",
  LL_UTF8_STRING: "{ { { i32, i32 }, i32, i32 }, i32, i32, ptr, [0 x i8] }",
  LL_EXTERNAL_BYTES: "{ ptr, i32, ptr, ptr }",
  LL_BYTES_OBJECT: "{ { i32, i32 }, ptr, i32, { i32, [4 x i32] } }",
  LL_ARRAY_OBJECT: "{ { i32, i32 }, i32, i32, ptr, ptr, i32 }",
  LL_TABLE_ENTRY: "{ i32, i32 }",
  LL_TABLE_OBJECT: "{ { i32, i32 }, i64, ptr, i32, i32, i32, i32, [4 x i64], ptr, i64, i32 }",
  LL_TABLE_CURSOR: "{ i64, i32, i32 }",
  LL_CAPTURED_VALUE_OBJECT: "{ { i32, i32 }, i32 }",
  LL_CAPTURED_SCALAR_OBJECT: "{ { i32, i32 }, i32 }",
  LL_BIG_INT_OBJECT: "{ { i32, i32 }, i32, i32, [0 x i64] }",
  LL_MEMBER_INFO: "{ ptr, i32, i32, ptr, ptr, i32, ptr, ptr }",
  LL_METHOD_INFO: "{ ptr }",
  LL_FUNCTION_INFO: "{ ptr, i32, i32 }",
  LL_TYPE_INFO: "{ i32, i32, i32, ptr, ptr, i32, i32, i32, i32, ptr, ptr, ptr, ptr }",
  LL_ENTRY_INFO: "{ ptr, i32 }",
  LL_PROGRAM_INFO: "{ i64, ptr, i32, i32, ptr, ptr }",
  LL_MESSAGE: "{ i64, i32, { i32, [4 x i32] } }",
  LL_ISOLATE: "{ ptr, i32, ptr, {}, [0 x i8], {} }",
  LL_NATIVE_OBJECT: "{ { i32, i32 }, ptr }",
  LL_NATIVE_V_TABLE: "{ ptr, ptr, i32, i32, i32, i32, i32, ptr, ptr, ptr }",
  LL_HOT_SYMBOL: "{ ptr, i64, ptr }",
  LL_HOT_TABLE: "{ i64, ptr }",
  LL_IDLE_CONTEXT: "{ ptr, ptr }",
  LL_RUNTIME_SYMBOL: "{ ptr, i64, ptr }",
  LL_RUNTIME_SYMBOLS: "{ i64, ptr, ptr }",
  LL_INSPECT_FUNCTION: "{ ptr, ptr, ptr, i32, i32, i32, i32, i32 }",
  LL_INSPECT_FRAME: "{ ptr, ptr, i32, i32, i32 }",
  LL_INSPECT_THREAD: "{ i8, ptr }",
} as const;
export const STD_BRAND_GROUPS: readonly (readonly [number, readonly string[]])[] = [
  [1, ["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array"]],
  [2, ["Date"]],
  [3, ["RegExp"]],
  [4, ["Promise"]],
  [5, ["WeakMap"]],
  [6, ["WeakRef"]],
  [7, ["FinalizationRegistry"]],
  [8, ["ArrayBuffer"]],
  [9, ["Map"]],
  [10, ["Set"]],
  [11, ["WeakSet"]],
  [12, ["SharedArrayBuffer"]],
  [13, ["DataView"]],
  [14, ["BufferState", "TypedArrayState", "ViewState"]],
  [15, ["Error"]],
];
export const INT64_MIN: bigint = -(1n << 63n);
