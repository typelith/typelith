import LithFormal.Boundary

-- Authoritative desktop and AAPCS32 C ABI. Rust and LLVM declarations are derived below.
namespace LithFormal.Abi


def TYPE_NONE : BitVec 32 := 0x0
def TYPE_ASCII_STRING : BitVec 32 := 0x1
def TYPE_UTF16_STRING : BitVec 32 := 0x2
def TYPE_UTF8_STRING : BitVec 32 := 0x3
def TYPE_VALUE_ARRAY : BitVec 32 := 0x4
def TYPE_NUMBER_ARRAY : BitVec 32 := 0x5
def TYPE_BOXED_I32 : BitVec 32 := 0x6
def TYPE_CAPTURED_VALUE : BitVec 32 := 0xc
def TYPE_ARRAY_STORAGE : BitVec 32 := 0xd
def TYPE_CAPTURED_SCALAR : BitVec 32 := 0xe
def TYPE_BOXED_I64 : BitVec 32 := 0xe
def HF_READ_ONLY : BitVec 32 := 0x1000000
def HF_HAS_WEAK : BitVec 32 := 0x2000000
def HF_LARGE_BLOCK : BitVec 32 := 0x4000000
def HF_SHARED_ASCII : BitVec 32 := 0x8000000
def HF_IN_ZCT : BitVec 32 := 0x10000000
-- The object has a number in the table of the inspector, which has to hear of its death.
def HF_NUMBERED : BitVec 32 := 0x20000000
def HF_STATIC : BitVec 32 := 0x40000000
def OBJECT_EXT_SLOT : BitVec 32 := 0x0
def OBJECT_FIRST_FIELD : BitVec 32 := 0x1
def VAL_NULL : BitVec 64 := 0x0
def VAL_UNDEFINED : BitVec 64 := 0x1
def VAL_FALSE : BitVec 64 := 0x2
def VAL_TRUE : BitVec 64 := 0x3
def VAL_EXCEPTION : BitVec 64 := 0x4
def VAL_HOLE : BitVec 64 := 0x5
def HEAP_REF_MIN : BitVec 64 := 0x1000
def DOUBLE_OFFSET : BitVec 64 := 0x2000000000000
def CANONICAL_NAN : BitVec 64 := 0x7ff8000000000000
def F32_CANONICAL_NAN : BitVec 32 := 0x7fc00000
def VAL32_TAG_MASK : BitVec 32 := 3
def VAL32_SMI_TAG : BitVec 32 := 2
def VAL32_FLOAT_TAG : BitVec 32 := 1
def VAL32_SMI_SHIFT : BitVec 32 := 2

/-- Aligned words split at the heap floor. Both odd tags encode floats. -/
theorem val32Space_partition (v : BitVec 32) :
    let aligned := v &&& VAL32_TAG_MASK = 0
    let smi := v &&& VAL32_TAG_MASK = VAL32_SMI_TAG
    let fp := v &&& VAL32_FLOAT_TAG = VAL32_FLOAT_TAG
    let floor := HEAP_REF_MIN.truncate 32
    (aligned ∧ v < floor ∧ ¬smi ∧ ¬fp) ∨
    (aligned ∧ floor ≤ v ∧ ¬smi ∧ ¬fp) ∨
    (¬aligned ∧ smi ∧ ¬fp) ∨ (¬aligned ∧ ¬smi ∧ fp) := by
  have tag : (v &&& VAL32_TAG_MASK).toNat = v.toNat % 4 := by
    rw [BitVec.toNat_and, show VAL32_TAG_MASK.toNat = 2^2 - 1 by rfl, Nat.and_two_pow_sub_one_eq_mod]
  have low : (v &&& VAL32_FLOAT_TAG).toNat = v.toNat % 2 := by
    rw [BitVec.toNat_and, show VAL32_FLOAT_TAG.toNat = 1 by rfl, Nat.and_one_is_mod]
  simp only [← BitVec.toNat_inj, tag, low, show (0 : BitVec 32).toNat = 0 by rfl,
    show VAL32_SMI_TAG.toNat = 2 by rfl, show VAL32_FLOAT_TAG.toNat = 1 by rfl,
    BitVec.lt_def, BitVec.le_def]
  rw [← Nat.mod_mod_of_dvd v.toNat (by decide : 2 ∣ 4)]
  have h := Nat.mod_lt v.toNat (by decide : 0 < 4)
  generalize v.toNat % 4 = t at *
  omega

def EXCEPTION_F64_BITS : BitVec 64 := 0x7ff0deadbeef0001
def TYPE_ID_MASK : BitVec 32 := 0xffffff
def IMMORTAL_COUNT : BitVec 32 := 0x40000000
def ARRAY_EMPTY_INLINE_CAP : BitVec 32 := 0x3
def ARRAY_INLINE_MAX : BitVec 32 := 0x20
def TYPE_OPAQUE : BitVec 32 := 0x10
def TYPE_MAP : BitVec 32 := 0x11
def TYPE_SET : BitVec 32 := 0x12
def TYPE_RECORD : BitVec 32 := 0x13
def TYPE_BIGINT : BitVec 32 := 0x14
def TYPE_FIRST_GENERATED : BitVec 32 := 0x15
def TYPE_BYTES : BitVec 32 := 0xf
def BIRTH_REGISTER_ZCT : BitVec 32 := 0x0
def BIRTH_SKIP_ZCT : BitVec 32 := 0x1
def COLLECT_ZERO_COUNT : BitVec 32 := 0x0
def COLLECT_FULL : BitVec 32 := 0x2
def MEMBER_READONLY : BitVec 32 := 0x1
def MEMBER_METHOD : BitVec 32 := 0x2
def MEMBER_GETTER : BitVec 32 := 0x4
def MEMBER_SETTER : BitVec 32 := 0x8
def PORT_ONCE : BitVec 32 := 0x1
def PORT_KEEP_ALIVE : BitVec 32 := 0x2
def MESSAGE_PORT : BitVec 32 := 0x1
def MESSAGE_ERROR_PORT : BitVec 32 := 0x2
def SIGNAL_PORT : BitVec 32 := 0x3
def IDLE_PORT : BitVec 32 := 0x5
def FIRST_DYNAMIC_PORT : BitVec 32 := 0x40
def MEMBER_REFLECT : BitVec 32 := 0x10
def MEMBER_NON_ENUMERABLE : BitVec 32 := 0x20
def MEMBER_STDLIB_GLOBAL : BitVec 32 := 0x40
def MEMBER_NON_CONFIGURABLE : BitVec 32 := 0x80
def MEMBER_HIDDEN : BitVec 32 := 0x100
def MEMBER_GLOBAL : BitVec 32 := 0x200
def MEMBER_INHERITED : BitVec 32 := 0x400
def TYPE_FLAG_ANONYMOUS : BitVec 32 := 0x1
def TYPE_FLAG_INHERITED_SLOTS : BitVec 32 := 0x2
def TYPE_STD_BRAND_SHIFT : BitVec 32 := 0x2
def TYPE_STD_BRAND_MASK : BitVec 32 := 0x3c
def FUNCTION_OWN_PROTOTYPE : BitVec 32 := 0x8
def FUNCTION_CLASS : BitVec 32 := 0x10
def TYPE_NATIVE_FUNCTION : BitVec 32 := 0xfffffe
def NATIVE_SEND : BitVec 32 := 0x1
def BIGINT_HEAP_TAG : BitVec 64 := 0x1
def BIGINT_OP_ADD : BitVec 32 := 0x0
def BIGINT_OP_SUB : BitVec 32 := 0x1
def BIGINT_OP_MUL : BitVec 32 := 0x2
def BIGINT_OP_DIV : BitVec 32 := 0x3
def BIGINT_OP_REM : BitVec 32 := 0x4
def BIGINT_OP_POW : BitVec 32 := 0x5
def BIGINT_OP_AND : BitVec 32 := 0x6
def BIGINT_OP_OR : BitVec 32 := 0x7
def BIGINT_OP_XOR : BitVec 32 := 0x8
def BIGINT_OP_SHL : BitVec 32 := 0x9
def BIGINT_OP_SAR : BitVec 32 := 0xa
def BIGINT_OP_NEG : BitVec 32 := 0x0
def BIGINT_OP_NOT : BitVec 32 := 0x1
def BIGINT_MAX_BITS : BitVec 64 := 0x40000000

def STATUS_OK : BitVec 32 := 0
def STATUS_EXCEPTION : BitVec 32 := 1
def STATUS_DONE : BitVec 32 := 2
def STATUS_CANCELLED : BitVec 32 := 3
def STATUS_OVERFLOW : BitVec 32 := 4
def STATUS_CLOSED : BitVec 32 := 5
def STATUS_INVALID_ARGUMENT : BitVec 32 := 6
def STATUS_OUT_OF_MEMORY : BitVec 32 := 7
def STATUS_DATA_CLONE_ERROR : BitVec 32 := 8
-- Hot-reload wire protocol (LITH_HOT_FD, little-endian u64 words): magic "LITHHOT1", the executor's batch verbs and the
-- final acknowledgement codes. The one place these numbers exist.
def INSPECT_TSX : BitVec 32 := 1
def INSPECT_COROUTINE : BitVec 32 := 2
def INSPECT_RAISED : BitVec 32 := 0x80000000
-- The gate of a thread: coroutines call the debugger from CHAINS on, statements only with STATEMENTS.
def INSPECT_CHAINS : BitVec 8 := 1
def INSPECT_STATEMENTS : BitVec 8 := 2
def HOT_MAGIC : BitVec 64 := 0x31544f484854494c
def HOT_COMMIT : BitVec 64 := 2
-- Separate commit flags word, reserved until both peers support hot slot admission.
def MAIN_ISOLATE_ONLY : BitVec 64 := 1
def SEG_EH_FRAME : BitVec 8 := 8
-- The kind of the descriptor of DWARF section i of an object is SEG_DWARF + i, in the order of the symbolizer.
def SEG_DWARF : BitVec 8 := 16
def HOT_APPLIED : BitVec 64 := 0
def HOT_RESTART_ISOLATES : BitVec 64 := 1
def HOT_ABORTED_TYPES : BitVec 64 := 2
def HOT_ABORTED_IMAGE : BitVec 64 := 3
def HOT_ABORTED_INIT : BitVec 64 := 4
-- Count word of a compiler-emitted alloc.stack object (header `<typeId> | HF_STATIC`); heap verification reports a stack object
-- that escaped into the heap when it reads this count (lith-runtime gc/debug.rs).
def STACK_SENTINEL : BitVec 32 := 0x53544b00
def REFERENCE_SCOPE_CURRENT : BitVec 32 := 0
def REFERENCE_SCOPE_CLOSED : BitVec 32 := 1
def REFERENCE_SCOPE_FOREIGN : BitVec 32 := 2

/-- A standard-library builtin class group carrying one 4-bit brand in `TypeInfo.flags` (`TYPE_STD_BRAND_*`). The brand
number is the position + 1, fixed here and nowhere else: the emitter assigns brands by `STD_BRAND_GROUPS`, std and the
runtime compare against `STD_BRAND_<NAME>`. Brand 0 means "none". -/
structure StdBrand where
  name : String
  classes : List String

def stdBrands : List StdBrand := [
  ⟨"TYPED_ARRAY", ["Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array", "Uint32Array",
    "Float32Array", "Float64Array"]⟩,
  ⟨"DATE", ["Date"]⟩, ⟨"REGEXP", ["RegExp"]⟩, ⟨"PROMISE", ["Promise"]⟩, ⟨"WEAK_MAP", ["WeakMap"]⟩,
  ⟨"WEAK_REF", ["WeakRef"]⟩, ⟨"FINALIZATION_REGISTRY", ["FinalizationRegistry"]⟩, ⟨"ARRAY_BUFFER", ["ArrayBuffer"]⟩,
  ⟨"MAP", ["Map"]⟩, ⟨"SET", ["Set"]⟩, ⟨"WEAK_SET", ["WeakSet"]⟩, ⟨"SHARED_ARRAY_BUFFER", ["SharedArrayBuffer"]⟩,
  ⟨"DATA_VIEW", ["DataView"]⟩, ⟨"STD_STATE", ["BufferState", "TypedArrayState", "ViewState"]⟩, ⟨"ERROR", ["Error"]⟩]

structure Constant where
  name : String
  rustType : String
  value : Nat
  wide : Bool := false

def constants : List Constant := [
  ⟨"TYPE_NONE", "TypeId", TYPE_NONE.toNat, false⟩,
  ⟨"TYPE_ASCII_STRING", "TypeId", TYPE_ASCII_STRING.toNat, false⟩,
  ⟨"TYPE_UTF16_STRING", "TypeId", TYPE_UTF16_STRING.toNat, false⟩,
  ⟨"TYPE_UTF8_STRING", "TypeId", TYPE_UTF8_STRING.toNat, false⟩,
  ⟨"TYPE_VALUE_ARRAY", "TypeId", TYPE_VALUE_ARRAY.toNat, false⟩,
  ⟨"TYPE_NUMBER_ARRAY", "TypeId", TYPE_NUMBER_ARRAY.toNat, false⟩,
  ⟨"TYPE_BOXED_I32", "TypeId", TYPE_BOXED_I32.toNat, false⟩,
  ⟨"TYPE_CAPTURED_VALUE", "TypeId", TYPE_CAPTURED_VALUE.toNat, false⟩,
  ⟨"TYPE_ARRAY_STORAGE", "TypeId", TYPE_ARRAY_STORAGE.toNat, false⟩,
  ⟨"TYPE_CAPTURED_SCALAR", "TypeId", TYPE_CAPTURED_SCALAR.toNat, false⟩,
  ⟨"TYPE_BOXED_I64", "TypeId", TYPE_BOXED_I64.toNat, false⟩,
  ⟨"HF_READ_ONLY", "u32", HF_READ_ONLY.toNat, false⟩,
  ⟨"HF_HAS_WEAK", "u32", HF_HAS_WEAK.toNat, false⟩,
  ⟨"HF_LARGE_BLOCK", "u32", HF_LARGE_BLOCK.toNat, false⟩,
  ⟨"HF_SHARED_ASCII", "u32", HF_SHARED_ASCII.toNat, false⟩,
  ⟨"HF_IN_ZCT", "u32", HF_IN_ZCT.toNat, false⟩,
  ⟨"HF_NUMBERED", "u32", HF_NUMBERED.toNat, false⟩,
  ⟨"HF_STATIC", "u32", HF_STATIC.toNat, false⟩,
  ⟨"OBJECT_EXT_SLOT", "u32", OBJECT_EXT_SLOT.toNat, false⟩,
  ⟨"OBJECT_FIRST_FIELD", "u32", OBJECT_FIRST_FIELD.toNat, false⟩,
  ⟨"VAL_NULL", "Value", VAL_NULL.toNat, true⟩,
  ⟨"VAL_UNDEFINED", "Value", VAL_UNDEFINED.toNat, true⟩,
  ⟨"VAL_FALSE", "Value", VAL_FALSE.toNat, true⟩,
  ⟨"VAL_TRUE", "Value", VAL_TRUE.toNat, true⟩,
  ⟨"VAL_EXCEPTION", "Value", VAL_EXCEPTION.toNat, true⟩,
  ⟨"VAL_HOLE", "Value", VAL_HOLE.toNat, true⟩,
  ⟨"HEAP_REF_MIN", "u64", HEAP_REF_MIN.toNat, true⟩,
  ⟨"DOUBLE_OFFSET", "u64", DOUBLE_OFFSET.toNat, true⟩,
  ⟨"CANONICAL_NAN", "u64", CANONICAL_NAN.toNat, true⟩,
  ⟨"F32_CANONICAL_NAN", "u32", F32_CANONICAL_NAN.toNat, false⟩,
  ⟨"VAL32_TAG_MASK", "u32", VAL32_TAG_MASK.toNat, false⟩,
  ⟨"VAL32_SMI_TAG", "u32", VAL32_SMI_TAG.toNat, false⟩,
  ⟨"VAL32_FLOAT_TAG", "u32", VAL32_FLOAT_TAG.toNat, false⟩,
  ⟨"VAL32_SMI_SHIFT", "u32", VAL32_SMI_SHIFT.toNat, false⟩,
  ⟨"EXCEPTION_F64_BITS", "u64", EXCEPTION_F64_BITS.toNat, true⟩,
  ⟨"TYPE_ID_MASK", "u32", TYPE_ID_MASK.toNat, false⟩,
  ⟨"IMMORTAL_COUNT", "u32", IMMORTAL_COUNT.toNat, false⟩,
  ⟨"ARRAY_EMPTY_INLINE_CAP", "u32", ARRAY_EMPTY_INLINE_CAP.toNat, false⟩,
  ⟨"ARRAY_INLINE_MAX", "u32", ARRAY_INLINE_MAX.toNat, false⟩,
  ⟨"TYPE_OPAQUE", "TypeId", TYPE_OPAQUE.toNat, false⟩,
  ⟨"TYPE_MAP", "TypeId", TYPE_MAP.toNat, false⟩,
  ⟨"TYPE_SET", "TypeId", TYPE_SET.toNat, false⟩,
  ⟨"TYPE_RECORD", "TypeId", TYPE_RECORD.toNat, false⟩,
  ⟨"TYPE_BIGINT", "TypeId", TYPE_BIGINT.toNat, false⟩,
  ⟨"TYPE_FIRST_GENERATED", "TypeId", TYPE_FIRST_GENERATED.toNat, false⟩,
  ⟨"TYPE_BYTES", "TypeId", TYPE_BYTES.toNat, false⟩,
  ⟨"BIRTH_REGISTER_ZCT", "u32", BIRTH_REGISTER_ZCT.toNat, false⟩,
  ⟨"BIRTH_SKIP_ZCT", "u32", BIRTH_SKIP_ZCT.toNat, false⟩,
  ⟨"COLLECT_ZERO_COUNT", "u32", COLLECT_ZERO_COUNT.toNat, false⟩,
  ⟨"COLLECT_FULL", "u32", COLLECT_FULL.toNat, false⟩,
  ⟨"MEMBER_READONLY", "u32", MEMBER_READONLY.toNat, false⟩,
  ⟨"MEMBER_METHOD", "u32", MEMBER_METHOD.toNat, false⟩,
  ⟨"MEMBER_GETTER", "u32", MEMBER_GETTER.toNat, false⟩,
  ⟨"MEMBER_SETTER", "u32", MEMBER_SETTER.toNat, false⟩,
  ⟨"TABLE_KIND_DEFAULT", "u32", TYPE_MAP.toNat, false⟩,
  ⟨"TABLE_KIND_SET", "u32", TYPE_SET.toNat, false⟩,
  ⟨"STATUS_ABORTED", "u32", STATUS_CANCELLED.toNat, false⟩,
  ⟨"BYTES_DETACHED", "u32", 3, false⟩,
  ⟨"OWN_ABSENT", "u32", 0, false⟩,
  ⟨"OWN_DATA", "u32", 1, false⟩,
  ⟨"OWN_GETTER", "u32", 2, false⟩,
  ⟨"OWN_SETTER", "u32", 4, false⟩,
  ⟨"OWN_NOT_OBJECT", "u32", 8, false⟩,
  ⟨"OWN_INHERITED", "u32", 16, false⟩,
  ⟨"ATOMIC_STORE", "u32", 0, false⟩,
  ⟨"ATOMIC_ADD", "u32", 1, false⟩,
  ⟨"ATOMIC_SUB", "u32", 2, false⟩,
  ⟨"ATOMIC_AND", "u32", 3, false⟩,
  ⟨"ATOMIC_OR", "u32", 4, false⟩,
  ⟨"ATOMIC_XOR", "u32", 5, false⟩,
  ⟨"ATOMIC_EXCHANGE", "u32", 6, false⟩,
  ⟨"PORT_ONCE", "u32", PORT_ONCE.toNat, false⟩,
  ⟨"PORT_KEEP_ALIVE", "u32", PORT_KEEP_ALIVE.toNat, false⟩,
  ⟨"MESSAGE_PORT", "PortId", MESSAGE_PORT.toNat, false⟩,
  ⟨"MESSAGE_ERROR_PORT", "PortId", MESSAGE_ERROR_PORT.toNat, false⟩,
  ⟨"SIGNAL_PORT", "PortId", SIGNAL_PORT.toNat, false⟩,
  ⟨"IDLE_PORT", "PortId", IDLE_PORT.toNat, false⟩,
  ⟨"FIRST_DYNAMIC_PORT", "u32", FIRST_DYNAMIC_PORT.toNat, false⟩,
  ⟨"MEMBER_REFLECT", "u32", MEMBER_REFLECT.toNat, false⟩,
  ⟨"MEMBER_NON_ENUMERABLE", "u32", MEMBER_NON_ENUMERABLE.toNat, false⟩,
  ⟨"MEMBER_STDLIB_GLOBAL", "u32", MEMBER_STDLIB_GLOBAL.toNat, false⟩,
  ⟨"MEMBER_NON_CONFIGURABLE", "u32", MEMBER_NON_CONFIGURABLE.toNat, false⟩,
  ⟨"MEMBER_HIDDEN", "u32", MEMBER_HIDDEN.toNat, false⟩,
  ⟨"MEMBER_GLOBAL", "u32", MEMBER_GLOBAL.toNat, false⟩,
  ⟨"MEMBER_INHERITED", "u32", MEMBER_INHERITED.toNat, false⟩,
  ⟨"TYPE_FLAG_ANONYMOUS", "u32", TYPE_FLAG_ANONYMOUS.toNat, false⟩,
  ⟨"TYPE_FLAG_INHERITED_SLOTS", "u32", TYPE_FLAG_INHERITED_SLOTS.toNat, false⟩,
  ⟨"TYPE_STD_BRAND_SHIFT", "u32", TYPE_STD_BRAND_SHIFT.toNat, false⟩,
  ⟨"TYPE_STD_BRAND_MASK", "u32", TYPE_STD_BRAND_MASK.toNat, false⟩,
  ⟨"FUNCTION_OWN_PROTOTYPE", "u32", FUNCTION_OWN_PROTOTYPE.toNat, false⟩,
  ⟨"FUNCTION_CLASS", "u32", FUNCTION_CLASS.toNat, false⟩,
  ⟨"TYPE_NATIVE_FUNCTION", "TypeId", TYPE_NATIVE_FUNCTION.toNat, false⟩,
  ⟨"NATIVE_SEND", "u32", NATIVE_SEND.toNat, false⟩,
  ⟨"BIGINT_HEAP_TAG", "u64", BIGINT_HEAP_TAG.toNat, true⟩,
  ⟨"BIGINT_OP_ADD", "u32", BIGINT_OP_ADD.toNat, false⟩,
  ⟨"BIGINT_OP_SUB", "u32", BIGINT_OP_SUB.toNat, false⟩,
  ⟨"BIGINT_OP_MUL", "u32", BIGINT_OP_MUL.toNat, false⟩,
  ⟨"BIGINT_OP_DIV", "u32", BIGINT_OP_DIV.toNat, false⟩,
  ⟨"BIGINT_OP_REM", "u32", BIGINT_OP_REM.toNat, false⟩,
  ⟨"BIGINT_OP_POW", "u32", BIGINT_OP_POW.toNat, false⟩,
  ⟨"BIGINT_OP_AND", "u32", BIGINT_OP_AND.toNat, false⟩,
  ⟨"BIGINT_OP_OR", "u32", BIGINT_OP_OR.toNat, false⟩,
  ⟨"BIGINT_OP_XOR", "u32", BIGINT_OP_XOR.toNat, false⟩,
  ⟨"BIGINT_OP_SHL", "u32", BIGINT_OP_SHL.toNat, false⟩,
  ⟨"BIGINT_OP_SAR", "u32", BIGINT_OP_SAR.toNat, false⟩,
  ⟨"BIGINT_OP_NEG", "u32", BIGINT_OP_NEG.toNat, false⟩,
  ⟨"BIGINT_OP_NOT", "u32", BIGINT_OP_NOT.toNat, false⟩,
  ⟨"BIGINT_MAX_BITS", "u64", BIGINT_MAX_BITS.toNat, true⟩,
  ⟨"STATUS_OK", "Status", STATUS_OK.toNat, false⟩,
  ⟨"STATUS_EXCEPTION", "Status", STATUS_EXCEPTION.toNat, false⟩,
  ⟨"STATUS_DONE", "Status", STATUS_DONE.toNat, false⟩,
  ⟨"STATUS_CANCELLED", "Status", STATUS_CANCELLED.toNat, false⟩,
  ⟨"STATUS_OVERFLOW", "Status", STATUS_OVERFLOW.toNat, false⟩,
  ⟨"STATUS_CLOSED", "Status", STATUS_CLOSED.toNat, false⟩,
  ⟨"STATUS_INVALID_ARGUMENT", "Status", STATUS_INVALID_ARGUMENT.toNat, false⟩,
  ⟨"STATUS_OUT_OF_MEMORY", "Status", STATUS_OUT_OF_MEMORY.toNat, false⟩,
  ⟨"STATUS_DATA_CLONE_ERROR", "Status", STATUS_DATA_CLONE_ERROR.toNat, false⟩,
  ⟨"REFERENCE_SCOPE_CURRENT", "u32", REFERENCE_SCOPE_CURRENT.toNat, false⟩,
  ⟨"REFERENCE_SCOPE_CLOSED", "u32", REFERENCE_SCOPE_CLOSED.toNat, false⟩,
  ⟨"REFERENCE_SCOPE_FOREIGN", "u32", REFERENCE_SCOPE_FOREIGN.toNat, false⟩,
  ⟨"INSPECT_TSX", "u32", INSPECT_TSX.toNat, false⟩,
  ⟨"INSPECT_COROUTINE", "u32", INSPECT_COROUTINE.toNat, false⟩,
  ⟨"INSPECT_RAISED", "u32", INSPECT_RAISED.toNat, false⟩,
  ⟨"INSPECT_CHAINS", "u8", INSPECT_CHAINS.toNat, false⟩,
  ⟨"INSPECT_STATEMENTS", "u8", INSPECT_STATEMENTS.toNat, false⟩,
  ⟨"HOT_MAGIC", "u64", HOT_MAGIC.toNat, true⟩,
  ⟨"HOT_COMMIT", "u64", HOT_COMMIT.toNat, true⟩,
  ⟨"MAIN_ISOLATE_ONLY", "u64", MAIN_ISOLATE_ONLY.toNat, true⟩,
  ⟨"SEG_EH_FRAME", "u8", SEG_EH_FRAME.toNat, false⟩,
  ⟨"SEG_DWARF", "u8", SEG_DWARF.toNat, false⟩,
  ⟨"HOT_APPLIED", "u64", HOT_APPLIED.toNat, true⟩,
  ⟨"HOT_RESTART_ISOLATES", "u64", HOT_RESTART_ISOLATES.toNat, true⟩,
  ⟨"HOT_ABORTED_TYPES", "u64", HOT_ABORTED_TYPES.toNat, true⟩,
  ⟨"HOT_ABORTED_IMAGE", "u64", HOT_ABORTED_IMAGE.toNat, true⟩,
  ⟨"HOT_ABORTED_INIT", "u64", HOT_ABORTED_INIT.toNat, true⟩,
  -- Physical slots consumed by lithrt_bytes_window, including the extension slot at zero.
  -- emit-native-app checks these against the real std class layouts and storage reps.
  ⟨"STD_TYPED_ARRAY_BUFFER_SLOT", "usize", 1, false⟩,
  ⟨"STD_TYPED_ARRAY_OFFSET_SLOT", "usize", 3, false⟩,
  ⟨"STD_TYPED_ARRAY_LENGTH_SLOT", "usize", 4, false⟩,
  ⟨"STD_BUFFER_STATE_SLOT", "usize", 1, false⟩,
  ⟨"STD_BUFFER_STATE_TOKEN_SLOT", "usize", 1, false⟩,
  ⟨"STACK_SENTINEL", "u32", STACK_SENTINEL.toNat, false⟩] ++
  stdBrands.zipIdx.map fun (b, i) => ⟨"STD_BRAND_" ++ b.name, "u32", i + 1, false⟩

structure Field where
  name : String
  rustType : String
  llvm : String
  size : Nat
  align : Nat

structure Layout where
  name : String
  declaration : String
  rustInstance : String
  fields : List Field
  documentation : String := ""
  derives : String := ""
  dst : Bool := false


def offsetsFrom : Nat → List Field → List Nat
  | _, [] => []
  | n, f :: fs => let off := alignUp n f.align; off :: offsetsFrom (off + f.size) fs

def Layout.alignment (l : Layout) : Nat := l.fields.foldl (fun a f => max a f.align) 1
def Layout.size (l : Layout) : Nat :=
  alignUp (l.fields.foldl (fun n f => alignUp n f.align + f.size) 0) l.alignment
def Layout.offsets (l : Layout) : List Nat := offsetsFrom 0 l.fields

def embedded (name rustType : String) (l : Layout) : Field :=
  ⟨name, rustType, "{ " ++ String.intercalate ", " (l.fields.map (·.llvm)) ++ " }", l.size, l.alignment⟩

def ObjectHeader : Layout := {
  name := "ObjectHeader", declaration := "ObjectHeader", rustInstance := "ObjectHeader"
  fields := [
    ⟨"ref_count", "u32", "i32", 4, 4⟩,
    ⟨"type_and_flags", "u32", "i32", 4, 4⟩]
  derives := "#[derive(Clone, Copy)]\n"
}

def SlotObject : Layout := {
  documentation := "/// Default is a DST; zero-length instantiations describe its allocation prefix.\n"
  name := "SlotObject", declaration := "SlotObject<S: ?Sized = [Slot]>", rustInstance := "SlotObject<[Slot; 0]>"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"slots", "S", "[0 x i64]", 0, 8⟩]
  dst := true
}

def ClosureObject : Layout := {
  documentation := "/// Callable object. Every caller (compiled code, `lithrt_call`) jumps straight to `code`: a compiled closure stores its\n/// `@lith_cthunk.*` adapter (a link-time relocation), a Rust function (`TYPE_NATIVE_FUNCTION`) stores\n/// `lithrt_native_closure_entry` with its `NativeObject` in `slots[0]`. Metadata of an `ObjectKind::Closure` row describes\n/// the words after the header as for `SlotObject`: slot 0 is `code` (declare it `SlotKind::None`; the collector never reads\n/// it as a Value), slot 1 is the own-property extension Value, and slot `i >= 2` is `slots[i - 2]`.\n/// `lithrt_call` (receiver `VAL_UNDEFINED`) calls a Rust function's vtable directly and returns its status unchanged;\n/// compiled code jumps to `code`, where a bare failure status becomes a pending exception. Known gap: that exception is\n/// a message string, not an `Error` object.\n/// Default is a DST; zero-length instantiations describe its allocation prefix.\n"
  name := "ClosureObject", declaration := "ClosureObject<S: ?Sized = [Slot]>", rustInstance := "ClosureObject<[Slot; 0]>"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"code", "ClosureEntryFn", "ptr", 8, 8⟩,
    ⟨"ext", "Value", "i64", 8, 8⟩,
    ⟨"slots", "S", "[0 x i64]", 0, 8⟩]
  dst := true
}

def StringHeader : Layout := {
  documentation := "/// length: UTF-16 code-unit length for all three representations.\n"
  name := "StringHeader", declaration := "StringHeader", rustInstance := "StringHeader"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"length", "u32", "i32", 4, 4⟩,
    ⟨"hash", "u32", "i32", 4, 4⟩]
}

def AsciiString : Layout := {
  name := "AsciiString", declaration := "AsciiString<B: ?Sized = [u8]>", rustInstance := "AsciiString<[u8; 0]>"
  fields := [
    embedded "prefix" "StringHeader" StringHeader,
    ⟨"bytes", "B", "[0 x i8]", 0, 1⟩]
  dst := true
}

def Utf16String : Layout := {
  name := "Utf16String", declaration := "Utf16String<U: ?Sized = [u16]>", rustInstance := "Utf16String<[u16; 0]>"
  fields := [
    embedded "prefix" "StringHeader" StringHeader,
    ⟨"units", "U", "[0 x i16]", 0, 2⟩]
  dst := true
}

def Utf8String : Layout := {
  documentation := "/// utf16: Thin pointer to a Utf16String allocation, null until materialized.\n"
  name := "Utf8String", declaration := "Utf8String<B: ?Sized = [u8]>", rustInstance := "Utf8String<[u8; 0]>"
  fields := [
    embedded "prefix" "StringHeader" StringHeader,
    ⟨"byte_length", "u32", "i32", 4, 4⟩,
    ⟨"reserved", "u32", "i32", 4, 4⟩,
    ⟨"utf16", "ObjectPtr<StringHeader>", "ptr", 8, 8⟩,
    ⟨"bytes", "B", "[0 x i8]", 0, 1⟩]
  dst := true
}

def ExternalBytes : Layout := {
  name := "ExternalBytes", declaration := "ExternalBytes", rustInstance := "ExternalBytes"
  fields := [
    ⟨"data", "*mut u8", "ptr", 8, 8⟩,
    ⟨"length", "usize", "i64", 8, 8⟩,
    ⟨"owner", "*mut c_void", "ptr", 8, 8⟩,
    ⟨"release", "Option<ReleaseBytes>", "ptr", 8, 8⟩]
}

def BytesObject : Layout := {
  name := "BytesObject", declaration := "BytesObject", rustInstance := "BytesObject"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"data", "*mut u8", "ptr", 8, 8⟩,
    ⟨"length", "usize", "i64", 8, 8⟩,
    ⟨"source", "BytesSource", "{ i32, [4 x i64] }", 40, 8⟩]
}

def ArrayObject : Layout := {
  documentation := "/// storage: Null for inline storage; otherwise the TYPE_ARRAY_STORAGE owner.\n"
  name := "ArrayObject", declaration := "ArrayObject<T>", rustInstance := "ArrayObject<Value>"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"length", "u32", "i32", 4, 4⟩,
    ⟨"capacity", "u32", "i32", 4, 4⟩,
    ⟨"data", "*mut T", "ptr", 8, 8⟩,
    ⟨"storage", "ObjectPtr<ObjectHeader>", "ptr", 8, 8⟩,
    ⟨"ext", "Value", "i64", 8, 8⟩]
}

def TableEntry : Layout := {
  name := "TableEntry", declaration := "TableEntry", rustInstance := "TableEntry"
  fields := [
    ⟨"key", "Value", "i64", 8, 8⟩,
    ⟨"value", "Value", "i64", 8, 8⟩]
  derives := "#[derive(Clone, Copy)]\n"
}

def TableObject : Layout := {
  documentation := "/// length: Used entry positions (including deleted ones), then allocated positions.\n/// tombstone_count: Deleted entries below `length`: their key is VAL_HOLE (never a JS value) until compaction drops them.\n/// index: The runtime's private hash index (empty and unallocated for small tables), see [`TableIndex`].\n/// positions: Monotonic insertion positions survive compaction; one per entry.\n"
  name := "TableObject", declaration := "TableObject", rustInstance := "TableObject"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"seed", "u64", "i64", 8, 8⟩,
    ⟨"entries", "*mut TableEntry", "ptr", 8, 8⟩,
    ⟨"length", "u32", "i32", 4, 4⟩,
    ⟨"capacity", "u32", "i32", 4, 4⟩,
    ⟨"size", "u32", "i32", 4, 4⟩,
    ⟨"tombstone_count", "u32", "i32", 4, 4⟩,
    ⟨"index", "TableIndex", "[4 x i64]", 32, 8⟩,
    ⟨"positions", "*mut u64", "ptr", 8, 8⟩,
    ⟨"next_position", "u64", "i64", 8, 8⟩,
    ⟨"generation", "u32", "i32", 4, 4⟩]
}

def TableCursor : Layout := {
  documentation := "/// Zero initializes a live iterator. next == u64::MAX is permanently exhausted.\n/// On compaction, generation changes and index is restored using next.\n"
  name := "TableCursor", declaration := "TableCursor", rustInstance := "TableCursor"
  fields := [
    ⟨"next", "u64", "i64", 8, 8⟩,
    ⟨"index", "u32", "i32", 4, 4⟩,
    ⟨"generation", "u32", "i32", 4, 4⟩]
  derives := "#[derive(Clone, Copy, Default)]\n"
}

def CapturedValueObject : Layout := {
  name := "CapturedValueObject", declaration := "CapturedValueObject", rustInstance := "CapturedValueObject"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"value", "Value", "i64", 8, 8⟩]
}

def CapturedScalarObject : Layout := {
  name := "CapturedScalarObject", declaration := "CapturedScalarObject", rustInstance := "CapturedScalarObject"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"value", "Slot", "i64", 8, 8⟩]
}

def BigIntObject : Layout := {
  documentation := "/// Immutable arbitrary-precision integer.\n/// Magnitude in base 2^64, least significant limb first, no high zero limb;\n/// zero has length 0 and sign 0. Compiled code holds small values unboxed\n/// (BigReg, i128) and boxes into this object only for Value positions.\n/// sign: 0 non-negative, 1 negative.\n/// length: Number of limbs.\n"
  name := "BigIntObject", declaration := "BigIntObject<L: ?Sized = [u64]>", rustInstance := "BigIntObject<[u64; 0]>"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"sign", "u32", "i32", 4, 4⟩,
    ⟨"length", "u32", "i32", 4, 4⟩,
    ⟨"limbs", "L", "[0 x i64]", 0, 8⟩]
  dst := true
}

def MemberInfo : Layout := {
  documentation := "/// accepts: Compiled predicate for a declared Value field, including its erased primitive alternatives.\n/// value: MEMBER_METHOD: the method value (the implementation's `.rodata` static closure); 0 when the program never reads this method as a value (the runtime then has no value for it).\n/// getter: MEMBER_GETTER: the getter's selector entry. Without MEMBER_GETTER: a data property read through an entry (a native class field, read at its manifest offset). The result is VAL_EXCEPTION when it threw (the exception is pending).\n/// setter: MEMBER_SETTER: the setter's selector entry (VAL_EXCEPTION when it threw).\n"
  name := "MemberInfo", declaration := "MemberInfo", rustInstance := "MemberInfo"
  fields := [
    ⟨"name", "ObjectPtr<StringHeader>", "ptr", 8, 8⟩,
    ⟨"slot", "u32", "i32", 4, 4⟩,
    ⟨"flags", "u32", "i32", 4, 4⟩,
    ⟨"method", "*const MethodInfo", "ptr", 8, 8⟩,
    ⟨"accepts", "Option<unsafe extern \"C\" fn(*mut Heap, Value) -> bool>", "ptr", 8, 8⟩,
    ⟨"value", "Value", "i64", 8, 8⟩,
    ⟨"getter", "Option<MemberGetter>", "ptr", 8, 8⟩,
    ⟨"setter", "Option<MemberSetter>", "ptr", 8, 8⟩]
}

def MethodInfo : Layout := {
  name := "MethodInfo", declaration := "MethodInfo", rustInstance := "MethodInfo"
  fields := [
    ⟨"invoke", "Trampoline", "ptr", 8, 8⟩]
}

def FunctionInfo : Layout := {
  name := "FunctionInfo", declaration := "FunctionInfo", rustInstance := "FunctionInfo"
  fields := [
    ⟨"name", "ObjectPtr<StringHeader>", "ptr", 8, 8⟩,
    ⟨"length", "u32", "i32", 4, 4⟩,
    ⟨"flags", "u32", "i32", 4, 4⟩]
}

def TypeInfo : Layout := {
  documentation := "/// name: The class name (a TYPE_FLAG_ANONYMOUS row — an object literal's class, a shape — has no JS class name). A closure row has\n/// the name of the function's constructor (`Function`, `AsyncFunction` …), a FUNCTION_CLASS row that of the class it extends or null.\n/// native_name: ObjectKind::Native: the lith-macros qualified type name lithrt_native_type finds the row by; null otherwise.\n"
  name := "TypeInfo", declaration := "TypeInfo", rustInstance := "TypeInfo"
  fields := [
    ⟨"kind", "ObjectKind", "i32", 4, 4⟩,
    ⟨"flags", "u32", "i32", 4, 4⟩,
    ⟨"slot_count", "u32", "i32", 4, 4⟩,
    ⟨"slot_kinds", "*const SlotKind", "ptr", 8, 8⟩,
    ⟨"name", "ObjectPtr<StringHeader>", "ptr", 8, 8⟩,
    ⟨"preorder", "u32", "i32", 4, 4⟩,
    ⟨"preorder_end", "u32", "i32", 4, 4⟩,
    ⟨"member_count", "u32", "i32", 4, 4⟩,
    ⟨"static_count", "u32", "i32", 4, 4⟩,
    ⟨"members", "*const MemberInfo", "ptr", 8, 8⟩,
    ⟨"statics", "*const MemberInfo", "ptr", 8, 8⟩,
    ⟨"function", "*const FunctionInfo", "ptr", 8, 8⟩,
    ⟨"native_name", "ObjectPtr<StringHeader>", "ptr", 8, 8⟩]
}

def EntryInfo : Layout := {
  name := "EntryInfo", declaration := "EntryInfo", rustInstance := "EntryInfo"
  fields := [
    ⟨"name", "ObjectPtr<StringHeader>", "ptr", 8, 8⟩,
    ⟨"globals_type", "TypeId", "i32", 4, 4⟩]
}

def ProgramInfo : Layout := {
  name := "ProgramInfo", declaration := "ProgramInfo", rustInstance := "ProgramInfo"
  fields := [
    ⟨"layout_hash", "u64", "i64", 8, 8⟩,
    ⟨"types", "*const TypeInfo", "ptr", 8, 8⟩,
    ⟨"type_count", "u32", "i32", 4, 4⟩,
    ⟨"entry_count", "u32", "i32", 4, 4⟩,
    ⟨"entries", "*const EntryInfo", "ptr", 8, 8⟩,
    ⟨"platform_symbols", "*const RuntimeSymbols", "ptr", 8, 8⟩]
}

def Message : Layout := {
  name := "Message", declaration := "Message", rustInstance := "Message"
  fields := [
    ⟨"port", "PortId", "i64", 8, 8⟩,
    ⟨"status", "Status", "i32", 4, 4⟩,
    ⟨"payload", "Payload", "{ i32, [4 x i64] }", 40, 8⟩]
}

def Isolate : Layout := {
  documentation := "/// globals: Per-isolate module globals: the slot base (`&slots[0]`) of this isolate's `ObjectKind::Globals` object, so compiled code reaches global slot `i` with one load of this word plus `8 * i` (no call, no TLS). Set when the isolate is created and never changed; the Globals object itself is immortal and traced by the runtime as before.\n/// stack_limit: The lowest stack address compiled code may enter a function at: the isolate thread's stack lower bound plus the runtime's reserve. Function entries compare their frame address with it (no call); below it is \"call stack exhausted\".\n/// images: Per-isolate dev image global segments; image zero is `globals`.\n/// heap: The isolate's heap starts here (REV4 R9): compiled code takes `iso + offset_of!(Isolate, heap)` as its `*mut Heap` (one GEP, no call); the runtime's own Isolate puts its Heap at this offset (checked there).\n"
  name := "Isolate", declaration := "Isolate", rustInstance := "Isolate"
  fields := [
    ⟨"globals", "*mut Slot", "ptr", 8, 8⟩,
    ⟨"stack_limit", "usize", "i64", 8, 8⟩,
    ⟨"images", "*const *mut Slot", "ptr", 8, 8⟩,
    ⟨"heap", "Heap", "{}", 0, 1⟩,
    ⟨"_private", "[u8; 0]", "[0 x i8]", 0, 1⟩,
    ⟨"_marker", "core::marker::PhantomData<*mut ()>", "{}", 0, 1⟩]
}

def NativeObject : Layout := {
  documentation := "/// Native allocation prefix. Payload begins at the vtable's data_offset.\n/// The vtable and all of its functions must outlive every instance.\n"
  name := "NativeObject", declaration := "NativeObject", rustInstance := "NativeObject"
  fields := [
    embedded "header" "ObjectHeader" ObjectHeader,
    ⟨"vtable", "*const NativeVTable", "ptr", 8, 8⟩]
}

def NativeVTable : Layout := {
  documentation := "/// type_id: Rust-only identity and diagnostic name; never part of the TS type namespace.\n"
  name := "NativeVTable", declaration := "NativeVTable", rustInstance := "NativeVTable"
  fields := [
    ⟨"type_id", "*const core::ffi::c_void", "ptr", 8, 8⟩,
    ⟨"type_name", "*const u8", "ptr", 8, 8⟩,
    ⟨"type_name_length", "usize", "i64", 8, 8⟩,
    ⟨"size", "usize", "i64", 8, 8⟩,
    ⟨"align", "usize", "i64", 8, 8⟩,
    ⟨"data_offset", "usize", "i64", 8, 8⟩,
    ⟨"flags", "u32", "i32", 4, 4⟩,
    ⟨"trace", "NativeTraceFn", "ptr", 8, 8⟩,
    ⟨"drop", "NativeDropFn", "ptr", 8, 8⟩,
    ⟨"call", "Option<NativeCallFn>", "ptr", 8, 8⟩]
  derives := "#[derive(Clone, Copy)]\n"
}

def HotSymbol : Layout := {
  documentation := "/// Host table row for the JIT: one exported host symbol. Rows are sorted by name bytes.\n"
  name := "HotSymbol", declaration := "HotSymbol", rustInstance := "HotSymbol"
  fields := [
    ⟨"name", "*const u8", "ptr", 8, 8⟩,
    ⟨"name_len", "u64", "i64", 8, 8⟩,
    ⟨"address", "*const u8", "ptr", 8, 8⟩]
}

def RuntimeSymbol : Layout := { HotSymbol with
  documentation := "/// Immutable name and code address bound by the MacroWorker JIT.\n"
  name := "RuntimeSymbol", declaration := "RuntimeSymbol", rustInstance := "RuntimeSymbol"
}

def RuntimeSymbols : Layout := {
  name := "RuntimeSymbols", declaration := "RuntimeSymbols", rustInstance := "RuntimeSymbols"
  fields := [
    ⟨"count", "u64", "i64", 8, 8⟩,
    ⟨"rows", "*const RuntimeSymbol", "ptr", 8, 8⟩,
    ⟨"platform", "*const RuntimeSymbols", "ptr", 8, 8⟩]
}

def HotTable : Layout := {
  documentation := "/// Host symbol table handed to the executor as the idle hook's `data`; immutable for the process lifetime.\n"
  name := "HotTable", declaration := "HotTable", rustInstance := "HotTable"
  fields := [
    ⟨"count", "u64", "i64", 8, 8⟩,
    ⟨"symbols", "*const HotSymbol", "ptr", 8, 8⟩]
}

def IdleContext : Layout := {
  documentation := "/// What the runtime hands the idle hook at every idle point of the main isolate (lithrt_set_idle_hook): wake the main\n/// isolate (from another thread), count the isolates running.\n"
  name := "IdleContext", declaration := "IdleContext", rustInstance := "IdleContext"
  fields := [
    ⟨"wake", "extern \"C\" fn()", "ptr", 8, 8⟩,
    ⟨"isolates", "extern \"C\" fn() -> u32", "ptr", 8, 8⟩]
  derives := "#[derive(Clone, Copy)]\n"
}

def InspectFunction : Layout := {
  documentation := "/// What the debugger knows of a function of a program built for it: static, one for each compiled body. Its texts are string\n/// literals.\n"
  name := "InspectFunction", declaration := "InspectFunction", rustInstance := "InspectFunction"
  fields := [
    ⟨"rows", "*const StringHeader", "ptr", 8, 8⟩,
    ⟨"module", "*const StringHeader", "ptr", 8, 8⟩,
    ⟨"name", "*const StringHeader", "ptr", 8, 8⟩,
    ⟨"image", "u32", "i32", 4, 4⟩,
    ⟨"def", "u32", "i32", 4, 4⟩,
    ⟨"line", "u32", "i32", 4, 4⟩,
    ⟨"column", "u32", "i32", 4, 4⟩,
    ⟨"flags", "u32", "i32", 4, 4⟩]
}

def InspectFrame : Layout := {
  documentation := "/// The record of a running function, in its own stack frame: linked at its entry, unlinked at each return. `detail` is the number\n/// of what the debugger keeps for it, 0 at the entry. `site` is 1 + the statement it is at, or 0; INSPECT_RAISED is set in it\n/// while an exception leaves the function it called. `coroutine` has a value only with INSPECT_COROUTINE.\n"
  name := "InspectFrame", declaration := "InspectFrame", rustInstance := "InspectFrame"
  fields := [
    ⟨"previous", "*mut InspectFrame", "ptr", 8, 8⟩,
    ⟨"function", "*const InspectFunction", "ptr", 8, 8⟩,
    ⟨"coroutine", "Value", "i64", 8, 8⟩,
    ⟨"detail", "u32", "i32", 4, 4⟩,
    ⟨"site", "u32", "i32", 4, 4⟩]
}

def InspectThread : Layout := {
  documentation := "/// What a compiled function reads of the debugger: whether a statement has to call it, and the innermost record of the thread.\n"
  name := "InspectThread", declaration := "InspectThread", rustInstance := "InspectThread"
  fields := [
    ⟨"gate", "core::sync::atomic::AtomicU8", "i8", 1, 1⟩,
    ⟨"top", "*mut InspectFrame", "ptr", 8, 8⟩]
}

def layouts : List Layout := [
  ObjectHeader, SlotObject, ClosureObject, StringHeader, AsciiString, Utf16String, Utf8String, ExternalBytes, BytesObject, ArrayObject, TableEntry, TableObject, TableCursor, CapturedValueObject, CapturedScalarObject, BigIntObject, MemberInfo, MethodInfo, FunctionInfo, TypeInfo, EntryInfo, ProgramInfo, Message, Isolate, NativeObject, NativeVTable, HotSymbol, HotTable, IdleContext, RuntimeSymbol, RuntimeSymbols, InspectFunction, InspectFrame, InspectThread]

-- The shared header prefixes contain only fixed u32s. Pointer fields include
-- nullable callbacks. AAPCS32 keeps eight-byte alignment for fixed u64s.
private def projectWord (f : Field) : Field :=
  if f.llvm == "ptr" then { f with size := 4, align := 4 }
  else match f.rustType with
  | "Value" | "Slot" | "usize" => { f with size := 4, align := 4, llvm := "i32" }
  | "S" => { f with align := 4, llvm := "[0 x i32]" }
  | _ => f

def Field.arm32 (f : Field) : Field :=
  if f.rustType == "BytesSource" || f.rustType == "Payload" then
    let bytes : Layout := { ExternalBytes with fields := ExternalBytes.fields.map projectWord }
    { f with size := 4 + bytes.size, align := 4, llvm := "{ i32, [4 x i32] }" }
  else projectWord f

def Layout.arm32 (l : Layout) : Layout := { l with fields := l.fields.map Field.arm32 }

def Constant.arm32 (c : Constant) : Constant :=
  if c.rustType == "Value" then { c with value := c.value * 4 } else c

def offset (l : Layout) (field : Nat) : Nat := l.offsets[field]!
def offsetsFor (project : Layout → Layout) (word : Nat) : List (String × Nat) :=
  let atField := fun l i => offset (project l) i
  [
  ("RUNTIME_SYMBOL_SIZE", (project RuntimeSymbol).size),
  ("OFF_RUNTIME_SYMBOL_NAME", atField RuntimeSymbol 0),
  ("OFF_RUNTIME_SYMBOL_NAME_LEN", atField RuntimeSymbol 1),
  ("OFF_RUNTIME_SYMBOL_ADDRESS", atField RuntimeSymbol 2),
  ("RUNTIME_SYMBOLS_SIZE", (project RuntimeSymbols).size),
  ("OFF_RUNTIME_SYMBOLS_COUNT", atField RuntimeSymbols 0),
  ("OFF_RUNTIME_SYMBOLS_ROWS", atField RuntimeSymbols 1),
  ("OFF_RUNTIME_SYMBOLS_PLATFORM", atField RuntimeSymbols 2),
  ("OFF_TYPE_AND_FLAGS", atField ObjectHeader 1),
  ("OFF_SLOTS", atField SlotObject 1),
  ("OFF_ARRAY_LENGTH", atField ArrayObject 1),
  ("OFF_STRING_LENGTH", atField StringHeader 1),
  ("OFF_ARRAY_DATA", atField ArrayObject 3),
  ("OFF_CLOSURE_CODE", atField ClosureObject 1),
  ("OFF_CLOSURE_EXT", atField ClosureObject 2),
  ("OFF_CLOSURE_SLOTS", atField ClosureObject 3),
  ("OFF_BOX_VALUE", atField CapturedValueObject 1),
  ("OFF_ISOLATE_STACK_LIMIT", atField Isolate 1),
  ("OFF_ISOLATE_IMAGES", atField Isolate 2),
  ("OFF_ISOLATE_HEAP", atField Isolate 3),
  ("OFF_BYTES_DATA", atField BytesObject 1),
  ("OFF_BYTES_LENGTH", atField BytesObject 2),
  ("OFF_HOT_SYMBOL_NAME_LEN", atField HotSymbol 1),
  ("OFF_HOT_SYMBOL_ADDRESS", atField HotSymbol 2),
  ("HOT_SYMBOL_SIZE", (project HotSymbol).size),
  ("OFF_HOT_TABLE_SYMBOLS", atField HotTable 1),
  ("HOT_TABLE_SIZE", (project HotTable).size),
  ("OFF_IDLE_ISOLATES", atField IdleContext 1),
  ("OFF_INSPECT_FRAME_FUNCTION", atField InspectFrame 1),
  ("OFF_INSPECT_FRAME_COROUTINE", atField InspectFrame 2),
  ("OFF_INSPECT_FRAME_DETAIL", atField InspectFrame 3),
  ("OFF_INSPECT_FRAME_SITE", atField InspectFrame 4),
  ("INSPECT_FRAME_SIZE", (project InspectFrame).size),
  ("OFF_INSPECT_TOP", atField InspectThread 1),
  ("IDLE_CONTEXT_SIZE", (project IdleContext).size),
  ("CLOSURE_PREFIX_SLOTS", (atField ClosureObject 3 - atField SlotObject 1) / word),
  ("BIGINT_PREFIX_SLOTS", (atField BigIntObject 3 - atField SlotObject 1) / word)]

def offsets := offsetsFor id 8

/-- The value emitted under a name of `offsets`, so the theorems below speak about the generated constants. -/
def emitted (name : String) : Nat := (offsets.lookup name).get!

theorem arm32Layout :
    TableEntry.arm32.size = 8 ∧ ClosureObject.arm32.offsets = [0, 8, 12, 16] ∧
    Isolate.arm32.offsets = [0, 4, 8, 12, 12, 12] ∧ Message.arm32.size = 32 := by decide

def HF_ALL : BitVec 32 := HF_READ_ONLY ||| HF_HAS_WEAK ||| HF_LARGE_BLOCK ||| HF_SHARED_ASCII ||| HF_IN_ZCT ||| HF_NUMBERED ||| HF_STATIC

def memberFlags : List (BitVec 32) := [MEMBER_READONLY, MEMBER_METHOD, MEMBER_GETTER,
  MEMBER_SETTER, MEMBER_REFLECT, MEMBER_NON_ENUMERABLE, MEMBER_STDLIB_GLOBAL,
  MEMBER_NON_CONFIGURABLE, MEMBER_HIDDEN, MEMBER_GLOBAL, MEMBER_INHERITED]

theorem dynamicGc_disjoint :
    HF_IN_ZCT &&& HF_HAS_WEAK = 0 ∧ HF_IN_ZCT &&& HF_NUMBERED = 0 ∧ HF_HAS_WEAK &&& HF_NUMBERED = 0 ∧
    (HF_IN_ZCT ||| HF_HAS_WEAK ||| HF_NUMBERED) &&& (TYPE_ID_MASK ||| HF_STATIC ||| HF_LARGE_BLOCK ||| HF_SHARED_ASCII ||| HF_READ_ONLY) = 0 ∧
    BIRTH_REGISTER_ZCT ≠ BIRTH_SKIP_ZCT := by decide

theorem headerMask_disjoint : TYPE_ID_MASK &&& HF_ALL = 0 := by decide
theorem memberFlags_disjoint : memberFlags.Pairwise (fun a b => a &&& b = 0) := by decide
theorem valueSpace_partition : VAL_HOLE < HEAP_REF_MIN ∧ HEAP_REF_MIN < DOUBLE_OFFSET := by decide
theorem generatedType_partition :
    TYPE_FIRST_GENERATED < TYPE_NATIVE_FUNCTION ∧ TYPE_NATIVE_FUNCTION ≤ TYPE_ID_MASK := by decide
theorem dstTail_aligned : ∀ l ∈ layouts, l.dst = true → (l.offsets.getLast!) % 8 = 0 := by
  decide
-- Every dynamic tail starts at a word boundary on ARM. BigInt limbs
-- additionally retain their fixed 8-byte AAPCS alignment.
theorem arm32TailAlignment :
    (∀ l ∈ layouts, l.dst = true → (l.arm32.offsets.getLast!) % 4 = 0) ∧
    (offset BigIntObject.arm32 3) % 8 = 0 ∧
    offset ClosureObject.arm32 3 = offset SlotObject.arm32 1 + 2 * 4 := by
  decide

theorem prefixSlots_exact :
    emitted "OFF_CLOSURE_SLOTS" = emitted "OFF_SLOTS" + 8 * emitted "CLOSURE_PREFIX_SLOTS" ∧
    offset BigIntObject 3 = emitted "OFF_SLOTS" + 8 * emitted "BIGINT_PREFIX_SLOTS" ∧
    emitted "CLOSURE_PREFIX_SLOTS" = 2 ∧ emitted "OFF_CLOSURE_EXT" = 16 := by decide

def reflectionSupport : String := "// This registry is evaluated by rustc, shared by the build script and layout generator.\n// DST size is the allocation prefix; the final offset is the start of the tail.\nmacro_rules! layout {\n    ($name:expr, $ty:ty, $dst:expr, $($field:tt),* $(,)?) => {\n        ($name, core::mem::size_of::<$ty>(), core::mem::align_of::<$ty>(),\n         &[$((stringify!($field), core::mem::offset_of!($ty, $field))),*], $dst)\n    };\n}\n#[repr(C)]\nstruct EnumLayout<T> {\n    tag: u32,\n    payload: T,\n}\nconst PAYLOAD_OFFSET: usize = core::mem::offset_of!(EnumLayout<ExternalBytes>, payload);\n/// (name, size or DST prefix size, alignment, field offsets, is DST).\n"

def reflectionRows : List (String × String) := [
  ("Status", "layout!(\"Status\", Status, false, 0),"),
  ("TypeId", "layout!(\"TypeId\", TypeId, false, 0),"),
  ("Value", "layout!(\"Value\", Value, false, 0),"),
  ("Immediate", "layout!(\"Immediate\", Immediate, false, 0),"),
  ("Slot", "layout!(\"Slot\", Slot, false, value, number, boolean, int32, bits),"),
  ("SlotKind", "layout!(\"SlotKind\", SlotKind, false, 0),"),
  ("ObjectKind", "layout!(\"ObjectKind\", ObjectKind, false,),"),
  ("StringVariant", "(\n        \"StringVariant\",\n        core::mem::size_of::<StringVariant>(),\n        core::mem::align_of::<StringVariant>(),\n        &[\n            (\"tag\", 0),\n            (\"Ascii\", PAYLOAD_OFFSET),\n            (\"Utf16\", PAYLOAD_OFFSET),\n            (\"Utf8\", PAYLOAD_OFFSET),\n        ],\n        false,\n    ),"),
  ("BytesSource", "(\n        \"BytesSource\",\n        core::mem::size_of::<BytesSource>(),\n        core::mem::align_of::<BytesSource>(),\n        &[\n            (\"tag\", 0),\n            (\"Owned.capacity\", PAYLOAD_OFFSET),\n            (\"External\", PAYLOAD_OFFSET),\n            (\"Shared\", PAYLOAD_OFFSET),\n        ],\n        false,\n    ),"),
  ("ArrayVariant", "(\n        \"ArrayVariant\",\n        core::mem::size_of::<ArrayVariant>(),\n        core::mem::align_of::<ArrayVariant>(),\n        &[\n            (\"tag\", 0),\n            (\"Value\", PAYLOAD_OFFSET),\n            (\"Number\", PAYLOAD_OFFSET),\n        ],\n        false,\n    ),"),
  ("PortId", "layout!(\"PortId\", PortId, false, 0),"),
  ("Payload", "(\n        \"Payload\",\n        core::mem::size_of::<Payload>(),\n        core::mem::align_of::<Payload>(),\n        &[\n            (\"tag\", 0),\n            (\"Immediate\", PAYLOAD_OFFSET),\n            (\"Bytes\", PAYLOAD_OFFSET),\n            (\"Detached\", PAYLOAD_OFFSET),\n        ],\n        false,\n    ),"),
  ("DetachedHandle", "layout!(\"DetachedHandle\", DetachedHandle, false, 0),"),
  ("IsolateReference", "layout!(\n        \"IsolateReference\",\n        IsolateReference,\n        false,\n        _private,\n        _marker\n    ),"),
  ("Detached", "layout!(\"Detached\", Detached, false, _private, _marker),"),
  ("Heap", "layout!(\"Heap\", Heap, false, _private, _marker),"),
  ("ObjectPtr", "layout!(\"ObjectPtr\", ObjectPtr<ObjectHeader>, false, 0, 1),"),
  ("TableIndex", "layout!(\"TableIndex\", TableIndex, false, 0),")]


def enumEncodings : List (String × List (String × Nat)) := [
  ("SlotKind", [("Value", 0), ("Float64", 1), ("Boolean", 2), ("Int32", 3), ("None", 4)]),
  ("ObjectKind", [("Builtin", 0), ("Object", 1), ("Closure", 3), ("Globals", 4), ("Native", 5)])]

-- Numeric elements occupy one Value word on either target.
def jsFloat (narrow : Bool) : String := if narrow then "f32" else "f64"

def reflectionOrder : List String := ["Status", "TypeId", "ObjectHeader", "NativeObject", "NativeVTable", "Value", "Immediate", "Slot", "SlotKind", "ObjectKind", "SlotObject", "ClosureObject", "StringHeader", "AsciiString", "Utf16String", "Utf8String", "StringVariant", "ExternalBytes", "BytesSource", "BytesObject", "ArrayObject<Value>", "ArrayObject<JsFloat>", "ArrayVariant", "TableEntry", "TableCursor", "TableObject", "CapturedValueObject", "CapturedScalarObject", "BigIntObject", "MemberInfo", "MethodInfo", "FunctionInfo", "TypeInfo", "EntryInfo", "ProgramInfo", "PortId", "Message", "Payload", "DetachedHandle", "Isolate", "IsolateReference", "Detached", "Heap", "ObjectPtr", "TableIndex"]

/-- Brand numbers are position + 1, fit the 4-bit field, and no class belongs to two groups. -/
theorem stdBrands_fit :
    stdBrands.length ≤ (TYPE_STD_BRAND_MASK >>> TYPE_STD_BRAND_SHIFT).toNat := by decide
theorem stdBrands_unique :
    (stdBrands.map (·.name)).Nodup ∧ (stdBrands.flatMap (·.classes)).Nodup := by decide
/-- The brand field sits above the two flag bits and below the rest of `TypeInfo.flags`. -/
theorem stdBrandField_disjoint :
    TYPE_STD_BRAND_MASK &&& (TYPE_FLAG_ANONYMOUS ||| TYPE_FLAG_INHERITED_SLOTS) = 0 := by decide
/-- The JIT-3 host table: the executor reads fixed words of 24-byte rows after a 16-byte header. -/
theorem hotTable_layout :
    emitted "HOT_SYMBOL_SIZE" = 24 ∧ emitted "OFF_HOT_SYMBOL_NAME_LEN" = 8 ∧ emitted "OFF_HOT_SYMBOL_ADDRESS" = 16 ∧
    emitted "HOT_TABLE_SIZE" = 16 ∧ emitted "OFF_HOT_TABLE_SYMBOLS" = 8 ∧ emitted "IDLE_CONTEXT_SIZE" = 16 ∧
    emitted "OFF_IDLE_ISOLATES" = 8 := by decide
/-- One store clears `detail` and `site`: they share the last eight bytes of the record. -/
theorem inspectFrame_layout :
    InspectFrame.offsets = [0, 8, 16, 24, 28] ∧ InspectFrame.size = 32 ∧
    offset InspectFrame.arm32 4 = offset InspectFrame.arm32 3 + 4 ∧ (offset InspectFrame.arm32 3) % 4 = 0 := by decide
theorem runtimeSymbols_layout :
    RuntimeSymbol.offsets = [0, 8, 16] ∧ RuntimeSymbol.size = 24 ∧ RuntimeSymbol.alignment = 8 ∧
    RuntimeSymbols.offsets = [0, 8, 16] ∧ RuntimeSymbols.size = 24 ∧ RuntimeSymbols.alignment = 8 := by decide
/-- `images` sits right after `stack_limit` and pushes the heap to 24. -/
theorem isolate_images : emitted "OFF_ISOLATE_IMAGES" = emitted "OFF_ISOLATE_STACK_LIMIT" + 8 ∧
    emitted "OFF_ISOLATE_HEAP" = emitted "OFF_ISOLATE_IMAGES" + 8 := by
  decide
theorem hotProtocol_distinct :
    ([HOT_APPLIED, HOT_RESTART_ISOLATES, HOT_ABORTED_TYPES, HOT_ABORTED_IMAGE, HOT_ABORTED_INIT]).Nodup := by decide

-- Emit the same variable-length rows in Rust and TS. The first
-- column identifies the relation, followed by its key and wire fields.
open Boundary in
def boundaryRows : List (List String) :=
  [["AbiManifestV1", "1"]] ++ vocab.map (fun (k, vs) => k :: vs) ++
  shared.flatMap (fun e =>
    let outs := (e.params.filter (·.role == "out")).length
    ["entry", e.symbol, e.result, e.pointee, (convention e.result outs).get!] ::
    e.params.map fun p => ["param", e.symbol, p.name, p.kind, p.role, p.escape, p.ownership]) ++
  carriers.map (fun (k, c) => ["RecordOut", k, toString (width c), owner c])

end LithFormal.Abi
