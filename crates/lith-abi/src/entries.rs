// Rust parses the declarations once. The build script receives the same tokens
// as the C declarations, including managed names and parameter attributes.
macro_rules! abi_entries {
    ($domain:ident; $(
        $(#[managed($export:ident $(, $result:literal)?)])?
        $( [$conv:ident] )? $alias:ident = fn $name:ident($($(#[$attr:ident $(($hint:literal))?])* $arg:ident: $ty:ty),*) -> $ret:ty;
    )*) => {
        $(
            pub type $alias = unsafe extern "C" fn($($arg: $ty),*) -> $ret;
            extern "C" { pub fn $name($($arg: $ty),*) -> $ret; }
        )*
        abi_metadata!($domain, &[$(
            Entry {
                convention: concat!($(stringify!($conv))?), alias: stringify!($alias), symbol: stringify!($name), result: stringify!($ret),
                export: concat!($(stringify!($export))?), result_hint: concat!($($($result)?)?),
                args: &[$(Arg {
                    name: stringify!($arg), ty: stringify!($ty),
                    attrs: &[$((stringify!($attr), concat!($($hint)?))),*],
                }),*],
            }
        ),*]);
    };
}
abi_entries! {
    ENTRIES;
    LithrtAllocFn = fn lithrt_alloc(size: usize, align: usize) -> *mut u8;
    LithrtFreeFn = fn lithrt_free(ptr: *mut u8, size: usize, align: usize) -> ();
    LithallocAllocFn = fn lithalloc_alloc(size: usize, align: usize) -> *mut u8;
    LithallocFreeFn = fn lithalloc_free(ptr: *mut u8, size: usize, align: usize) -> ();
    LithallocReallocFn = fn lithalloc_realloc(ptr: *mut u8, old_size: usize, align: usize, new_size: usize) -> *mut u8;
    LithrtTrapFn = fn lithrt_trap(message: *const u8, unsupported: bool) -> ();
    LithrtGcAdjustExternalMemoryFn = fn lithrt_gc_adjust_external_memory(iso: *mut Isolate, delta: i64) -> ();
    LithrtGcAllocFn = fn lithrt_gc_alloc(iso: *mut Isolate, type_id: TypeId, slots: u32, #[birth] birth: u32) -> ObjectPtr<ObjectHeader>;
    LithrtGcRetainFn = fn lithrt_gc_retain(object: Value) -> ();
    LithrtGcPinFn = fn lithrt_gc_pin(iso: *mut Isolate, object: ObjectPtr<ObjectHeader>) -> ();
    LithrtGcUnpinFn = fn lithrt_gc_unpin(iso: *mut Isolate, object: ObjectPtr<ObjectHeader>) -> ();
    LithrtGcReleaseFn = fn lithrt_gc_release(iso: *mut Isolate, object: Value) -> ();
    LithrtIsolateCurrentFn = fn lithrt_isolate_current() -> *mut Isolate;
    LithrtIsolateHeapFn = fn lithrt_isolate_heap(iso: *mut Isolate) -> *mut Heap;
    LithrtIsolateReferenceFn = fn lithrt_isolate_reference(iso: *mut Isolate) -> *mut IsolateReference;
    LithrtIsolateReferenceCloneFn = fn lithrt_isolate_reference_clone(reference: *mut IsolateReference) -> *mut IsolateReference;
    #[managed(isolateReferenceRelease)]
    LithrtIsolateReferenceReleaseFn = fn lithrt_isolate_reference_release(reference: OwnedIsolateReference) -> ();
    #[managed(isolateRequestExit)]
    LithrtIsolateRequestExitFn = fn lithrt_isolate_request_exit(reference: *mut IsolateReference, code: i32) -> ();
    [infallible] LithrtIsolateExceptionFn = fn lithrt_isolate_exception(iso: *mut Isolate) -> Value;
    LithrtIsolateSetExceptionFn = fn lithrt_isolate_set_exception(iso: *mut Isolate, value: Value) -> ();
    #[managed(errorFrames)]
    [infallible] LithrtErrorFramesFn = fn lithrt_error_frames(iso: *mut Isolate) -> Value;
    #[managed(errorFramesText)]
    [infallible] LithrtErrorFramesTextFn = fn lithrt_error_frames_text(iso: *mut Isolate, frames: Value) -> Value;
    LithrtValueIsStringFn = fn lithrt_value_is_string(value: Value) -> bool;
    LithrtValueIsArrayFn = fn lithrt_value_is_array(value: Value) -> bool;
    LithrtValueStrictEqualsFn = fn lithrt_value_strict_equals(heap: *mut Heap, left: Value, right: Value) -> bool;
    #[managed(valueSameValueZero)]
    LithrtValueSameValueZeroFn = fn lithrt_value_same_value_zero(heap: *mut Heap, left: Value, right: Value) -> bool;
    LithrtValueTruthyFn = fn lithrt_value_truthy(value: Value) -> bool;
    LithrtValueTypeFn = fn lithrt_value_type(value: Value) -> TypeId;
    LithrtStringFromAsciiFn = fn lithrt_string_from_ascii(heap: *mut Heap, data: *const u8, length: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringFromUtf8Fn = fn lithrt_string_from_utf8(heap: *mut Heap, data: *const u8, length: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringFromUtf16Fn = fn lithrt_string_from_utf16(heap: *mut Heap, data: *const u16, length: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringLengthFn = fn lithrt_string_length(heap: *mut Heap, string: ObjectPtr<StringHeader>) -> u32;
    LithrtStringCodeUnitFn = fn lithrt_string_code_unit(heap: *mut Heap, string: ObjectPtr<StringHeader>, index: u32) -> u32;
    LithrtStringEqualsFn = fn lithrt_string_equals(heap: *mut Heap, left: ObjectPtr<StringHeader>, right: ObjectPtr<StringHeader>) -> bool;
    LithrtStringCompareFn = fn lithrt_string_compare(heap: *mut Heap, left: ObjectPtr<StringHeader>, right: ObjectPtr<StringHeader>) -> i32;
    LithrtStringConcatFn = fn lithrt_string_concat(heap: *mut Heap, left: ObjectPtr<StringHeader>, right: ObjectPtr<StringHeader>, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringConcatNFn = fn lithrt_string_concat_n(heap: *mut Heap, parts: *const ObjectPtr<StringHeader>, count: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringSliceFn = fn lithrt_string_slice(heap: *mut Heap, string: ObjectPtr<StringHeader>, start: u32, end: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringIndexOfFn = fn lithrt_string_index_of(heap: *mut Heap, string: ObjectPtr<StringHeader>, needle: ObjectPtr<StringHeader>, start: u32) -> i32;
    #[managed(jsonParse)]
    [infallible] LithrtJsonParseFn = fn lithrt_json_parse(heap: *mut Heap, text: ObjectPtr<StringHeader>, output: ObjectPtr<ArrayObject<Value>>) -> Value;
    #[managed(jsonQuote)]
    LithrtJsonQuoteFn = fn lithrt_json_quote(text: ObjectPtr<StringHeader>, bytes: ObjectPtr<BytesObject>, offset: usize, wide: bool) -> usize;
    // Index within the range of the first (last) byte that is `value`, or -1.
    #[managed(bytesFind)]
    LithrtBytesFindFn = fn lithrt_bytes_find(bytes: ObjectPtr<BytesObject>, offset: usize, length: usize, value: u32, last: bool) -> i32;
    #[managed(bytesSortNumeric)]
    LithrtBytesSortNumericFn = fn lithrt_bytes_sort_numeric(bytes: ObjectPtr<BytesObject>, offset: usize, count: usize, width: usize, signed: bool, float: bool) -> Status;
    #[managed(arrayShift)]
    LithrtArrayShiftFn = fn lithrt_array_shift(heap: *mut Heap, array: Value) -> Status;
    #[managed(jsonNumbers)]
    [infallible] LithrtJsonNumbersFn = fn lithrt_json_numbers(heap: *mut Heap, cursor: ObjectPtr<ArrayObject<Value>>, index: u32) -> Value;
    #[managed(objectOmitKey)]
    LithrtObjectOmitKeyFn = fn lithrt_object_omit_key(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool;
    #[managed(jsonOpen)]
    [infallible] LithrtJsonOpenFn = fn lithrt_json_open(heap: *mut Heap, text: ObjectPtr<StringHeader>, output: ObjectPtr<ArrayObject<Value>>) -> Value;
    #[managed(jsonKind)]
    LithrtJsonKindFn = fn lithrt_json_kind(cursor: ObjectPtr<ArrayObject<Value>>, index: u32) -> u32;
    #[managed(jsonNext)]
    LithrtJsonNextFn = fn lithrt_json_next(cursor: ObjectPtr<ArrayObject<Value>>, index: u32) -> u32;
    #[managed(jsonMatch)]
    LithrtJsonMatchFn = fn lithrt_json_match(cursor: ObjectPtr<ArrayObject<Value>>, index: u32, key: ObjectPtr<StringHeader>) -> bool;
    #[managed(jsonRead)]
    [infallible] LithrtJsonReadFn = fn lithrt_json_read(heap: *mut Heap, cursor: ObjectPtr<ArrayObject<Value>>, index: u32, output: ObjectPtr<ArrayObject<Value>>) -> Value;
    #[managed(stringToUpper)]
    LithrtStringToUpperFn = fn lithrt_string_to_upper(heap: *mut Heap, string: ObjectPtr<StringHeader>, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    #[managed(stringToLower)]
    LithrtStringToLowerFn = fn lithrt_string_to_lower(heap: *mut Heap, string: ObjectPtr<StringHeader>, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringToUtf8Fn = fn lithrt_string_to_utf8(heap: *mut Heap, string: ObjectPtr<StringHeader>, out: *mut u8, capacity: usize) -> usize;
    #[managed(stringUtf8Length)]
    LithrtStringUtf8LengthFn = fn lithrt_string_utf8_length(heap: *mut Heap, string: ObjectPtr<StringHeader>) -> usize;
    #[managed(stringEncodeUtf8)]
    LithrtStringEncodeUtf8Fn = fn lithrt_string_encode_utf8(heap: *mut Heap, string: ObjectPtr<StringHeader>, bytes: ObjectPtr<BytesObject>, offset: usize, capacity: usize) -> usize;
    #[managed(stringUtf8Units)]
    LithrtStringUtf8UnitsFn = fn lithrt_string_utf8_units(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, offset: usize, length: usize) -> i32;
    #[managed(stringDecodeUtf8)]
    LithrtStringDecodeUtf8Fn = fn lithrt_string_decode_utf8(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, offset: usize, length: usize, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtArrayNewFn = fn lithrt_array_new(heap: *mut Heap, kind: TypeId, length: u32, #[birth] birth: u32) -> ObjectPtr<ObjectHeader>;
    LithrtArrayLengthFn = fn lithrt_array_length(heap: *mut Heap, array: ObjectPtr<ObjectHeader>) -> u32;
    LithrtArraySetLengthFn = fn lithrt_array_set_length(heap: *mut Heap, array: ObjectPtr<ObjectHeader>, length: u32) -> Status;
    [status_out] LithrtArrayGetValueFn = fn lithrt_array_get_value(heap: *mut Heap, array: ObjectPtr<ArrayObject<Value>>, index: u32, #[out] out: *mut Value) -> Status;
    LithrtArraySetValueFn = fn lithrt_array_set_value(heap: *mut Heap, array: ObjectPtr<ArrayObject<Value>>, index: u32, value: Value) -> Status;
    LithrtArrayPushValueFn = fn lithrt_array_push_value(heap: *mut Heap, array: ObjectPtr<ArrayObject<Value>>, value: Value) -> Status;
    LithrtArrayCopyFn = fn lithrt_array_copy(heap: *mut Heap, dest: ObjectPtr<ObjectHeader>, dest_index: u32, source: ObjectPtr<ObjectHeader>, source_index: u32, count: u32) -> Status;
    LithrtSlotNewFn = fn lithrt_slot_new(heap: *mut Heap, type_id: TypeId, #[birth] birth: u32) -> ObjectPtr<SlotObject>;
    // Own properties of the unified Object (object/ext.rs): slot 0 ext (a TYPE_RECORD table) and VAL_HOLE deletes.
    #[managed(objectExtGet)]
    [infallible] LithrtObjectExtGetFn = fn lithrt_object_ext_get(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> Value;
    LithrtObjectExtHasFn = fn lithrt_object_ext_has(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool;
    LithrtObjectExtSetFn = fn lithrt_object_ext_set(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>, value: Value) -> bool;
    #[managed(objectOwnKind)]
    LithrtObjectOwnKindFn = fn lithrt_object_own_kind(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> u32;
    // Whether any extension ever named a member row of its object's type or a class value (object/ext.rs SHADOWS): until
    // then no own data property shadows a method or an inherited static.
    #[managed(objectShadowsAny)]
    LithrtObjectShadowsAnyFn = fn lithrt_object_shadows_any(heap: *mut Heap) -> bool;
    // S1: own reads from TypeInfo.members (a getter runs; VAL_EXCEPTION when it threw); the ToPrimitive method probe
    // (has_property / get_property also see a class's methods and accessors); the class name from the type row.
    #[managed(objectGetOwn)]
    [value_exc_sentinel] LithrtObjectGetOwnFn = fn lithrt_object_get_own(iso: *mut Isolate, object: Value, key: ObjectPtr<StringHeader>) -> Value;
    #[managed(objectHasProperty)]
    LithrtObjectHasPropertyFn = fn lithrt_object_has_property(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool;
    // no writable slot (a frozen object, a getter-only accessor), where Reflect.set answers false.
    #[managed(objectHasWritableProperty)]
    LithrtObjectHasWritablePropertyFn = fn lithrt_object_has_writable_property(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool;
    #[managed(objectGetProperty)]
    [value_exc_sentinel] LithrtObjectGetPropertyFn = fn lithrt_object_get_property(iso: *mut Isolate, object: Value, key: ObjectPtr<StringHeader>) -> Value;
    #[managed(objectGetInstanceProperty)]
    [value_exc_sentinel] LithrtObjectGetInstancePropertyFn = fn lithrt_object_get_instance_property(iso: *mut Isolate, object: Value, key: ObjectPtr<StringHeader>) -> Value;
    #[managed(objectClassName)]
    [infallible] LithrtObjectClassNameFn = fn lithrt_object_class_name(heap: *mut Heap, object: Value) -> Value;
    #[managed(objectFreeze)]
    LithrtObjectFreezeFn = fn lithrt_object_freeze(heap: *mut Heap, object: Value) -> ();
    // whether lithrt_object_freeze turned the writes of `object` off; a primitive has none.
    #[managed(objectIsFrozen)]
    LithrtObjectIsFrozenFn = fn lithrt_object_is_frozen(heap: *mut Heap, object: Value) -> bool;
    #[managed(objectSpreadSet)]
    LithrtObjectSpreadSetFn = fn lithrt_object_spread_set(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>, value: Value, preceding: u32) -> bool;
    #[managed(objectCopyKeys)]
    LithrtObjectCopyKeysFn = fn lithrt_object_copy_keys(heap: *mut Heap, object: Value, #[birth] birth: u32) -> ObjectPtr<ArrayObject<Value>>;
    #[managed(objectSet)]
    [status_out] LithrtObjectSetFn = fn lithrt_object_set(iso: *mut Isolate, object: Value, key: ObjectPtr<StringHeader>, value: Value, #[out] out: *mut bool) -> Status;
    #[managed(objectDelete)]
    LithrtObjectDeleteFn = fn lithrt_object_delete(heap: *mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool;
    #[managed(objectOwnKeys)]
    LithrtObjectOwnKeysFn = fn lithrt_object_own_keys(heap: *mut Heap, object: Value, #[birth] birth: u32) -> ObjectPtr<ArrayObject<Value>>;
    #[managed(objectOwnEntries)]
    LithrtObjectOwnEntriesFn = fn lithrt_object_own_entries(iso: *mut Isolate, object: Value, #[birth] birth: u32) -> ObjectPtr<ArrayObject<Value>>;
    #[managed(reflectGet)]
    [status_out] LithrtReflectGetFn = fn lithrt_reflect_get(iso: *mut Isolate, object: Value, name: ObjectPtr<StringHeader>, #[out] out: *mut Value) -> Status;
    #[managed(reflectSet)]
    [status_out] LithrtReflectSetFn = fn lithrt_reflect_set(iso: *mut Isolate, object: Value, name: ObjectPtr<StringHeader>, value: Value, #[out] out: *mut bool) -> Status;
    #[managed(reflectHas)]
    LithrtReflectHasFn = fn lithrt_reflect_has(iso: *mut Isolate, object: Value, name: ObjectPtr<StringHeader>) -> bool;
    [status_out] LithrtReflectCallFn = fn lithrt_reflect_call(iso: *mut Isolate, object: Value, name: ObjectPtr<StringHeader>, args: *const Value, argc: u32, #[out] out: *mut Value) -> Status;
    [infallible] LithrtReflectGlobalFn = fn lithrt_reflect_global(iso: *mut Isolate, name: ObjectPtr<StringHeader>) -> Value;
    #[managed(numberParse)]
    LithrtNumberParseFn = fn lithrt_number_parse(string: ObjectPtr<StringHeader>) -> f64;
    #[managed(numberParseFloat)]
    LithrtNumberParseFloatFn = fn lithrt_number_parse_float(string: ObjectPtr<StringHeader>) -> f64;
    #[managed(numberParseInt)]
    LithrtNumberParseIntFn = fn lithrt_number_parse_int(string: ObjectPtr<StringHeader>, radix: i32) -> f64;
    #[managed(numberToString)]
    LithrtNumberToStringFn = fn lithrt_number_to_string(heap: *mut Heap, value: f64, radix: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    #[managed(numberToFixed)]
    LithrtNumberToFixedFn = fn lithrt_number_to_fixed(heap: *mut Heap, value: f64, digits: i32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    #[managed(numberToPrecision)]
    LithrtNumberToPrecisionFn = fn lithrt_number_to_precision(heap: *mut Heap, value: f64, digits: i32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    #[managed(numberToExponential)]
    LithrtNumberToExponentialFn = fn lithrt_number_to_exponential(heap: *mut Heap, value: f64, digits: i32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    #[managed(bytesNew)]
    LithrtBytesNewFn = fn lithrt_bytes_new(heap: *mut Heap, length: usize, #[birth] birth: u32) -> ObjectPtr<BytesObject>;
    LithrtBytesWindowFn = fn lithrt_bytes_window(heap: *mut Heap, value: Value, width: u32, out: *mut Value) -> bool;
    // lith:ffi: pins storage a C call is using against detach / transfer (pin = false releases one pin).
    LithrtBytesPinFn = fn lithrt_bytes_pin(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, pin: bool) -> bool;
    [status_out] LithrtBytesDetachFn = fn lithrt_bytes_detach(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, #[out] out: *mut ExternalBytes) -> Status;
    LithrtBytesFromExternalFn = fn lithrt_bytes_from_external(heap: *mut Heap, external: ExternalBytes, #[birth] birth: u32) -> ObjectPtr<BytesObject>;
    LithrtSharedNewFn = fn lithrt_shared_new(length: usize, data: *mut *mut u8) -> SharedBlockHandle;
    LithrtSharedAcquireFn = fn lithrt_shared_acquire(heap: *mut Heap, value: Value, data: *mut *mut u8, length: *mut usize) -> SharedBlockHandle;
    LithrtSharedRetainFn = fn lithrt_shared_retain(#[shared_retain] block: SharedBlockHandle) -> SharedBlockHandle;
    LithrtSharedReleaseFn = fn lithrt_shared_release(#[consume_linear] block: SharedBlockHandle) -> ();
    LithrtBytesFromSharedFn = fn lithrt_bytes_from_shared(heap: *mut Heap, #[shared_retain] block: SharedBlockHandle, #[birth] birth: u32) -> ObjectPtr<BytesObject>;
    #[managed(bytesNewShared)]
    LithrtBytesNewSharedFn = fn lithrt_bytes_new_shared(heap: *mut Heap, length: usize, #[birth] birth: u32) -> ObjectPtr<BytesObject>;
    #[managed(bytesAtomicLoad)]
    [status_out] LithrtBytesAtomicLoadFn = fn lithrt_bytes_atomic_load(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, byte_index: usize, size: u32, signed: bool, #[out] out: *mut f64) -> Status;
    #[managed(bytesAtomicRmw)]
    [status_out] LithrtBytesAtomicRmwFn = fn lithrt_bytes_atomic_rmw(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, byte_index: usize, size: u32, signed: bool, op: u32, value: i32, #[out] out: *mut f64) -> Status;
    #[managed(bytesAtomicCas)]
    [status_out] LithrtBytesAtomicCasFn = fn lithrt_bytes_atomic_cas(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, byte_index: usize, size: u32, signed: bool, expected: i32, replacement: i32, #[out] out: *mut f64) -> Status;
    #[managed(bytesAtomicWait)]
    [status_out] LithrtBytesAtomicWaitFn = fn lithrt_bytes_atomic_wait(iso: *mut Isolate, bytes: ObjectPtr<BytesObject>, byte_index: usize, expected: i32, timeout_ms: f64, #[out] out: *mut u32) -> Status;
    #[managed(bytesAtomicWaitAsync)]
    [status_out] LithrtBytesAtomicWaitAsyncFn = fn lithrt_bytes_atomic_wait_async(iso: *mut Isolate, bytes: ObjectPtr<BytesObject>, byte_index: usize, expected: i32, timeout_ms: f64, #[ts("(status: number, outcome: unknown) => void")] closure: ObjectPtr<ClosureObject>, #[out] out: *mut u32) -> Status;
    #[managed(bytesAtomicNotify)]
    [status_out] LithrtBytesAtomicNotifyFn = fn lithrt_bytes_atomic_notify(heap: *mut Heap, bytes: ObjectPtr<BytesObject>, byte_index: usize, count: f64, #[out] out: *mut u32) -> Status;
    #[managed(jsonKeyHash)]
    LithrtJsonKeyHashFn = fn lithrt_json_key_hash(cursor: ObjectPtr<ArrayObject<Value>>, index: u32) -> u32;
    #[managed(jsonNumber)]
    LithrtJsonNumberFn = fn lithrt_json_number(cursor: ObjectPtr<ArrayObject<Value>>, index: u32) -> f64;
    #[managed(jsonString)]
    [infallible] LithrtJsonStringFn = fn lithrt_json_string(heap: *mut Heap, cursor: ObjectPtr<ArrayObject<Value>>, index: u32) -> Value;
    LithrtRegexValidateFn = fn lithrt_regex_validate(pattern: *const u16, length: u32, flags: *const u16, count: u32) -> bool;
    #[managed(regexCreate)]
    [status_out] LithrtRegexCreateFn = fn lithrt_regex_create(iso: *mut Isolate, heap: *mut Heap, pattern: ObjectPtr<StringHeader>, flags: ObjectPtr<StringHeader>, invalid: ObjectPtr<ClosureObject>, #[out] out: *mut Value) -> Status;
    #[managed(regexBits)]
    LithrtRegexBitsFn = fn lithrt_regex_bits(handle: Value) -> u32;
    #[managed(regexSource)]
    LithrtRegexSourceFn = fn lithrt_regex_source(heap: *mut Heap, handle: Value) -> ObjectPtr<StringHeader>;
    #[managed(regexFlags)]
    LithrtRegexFlagsFn = fn lithrt_regex_flags(heap: *mut Heap, handle: Value) -> ObjectPtr<StringHeader>;
    #[managed(regexFind)]
    LithrtRegexFindFn = fn lithrt_regex_find(heap: *mut Heap, handle: Value, text: ObjectPtr<StringHeader>, start: u32, end: bool) -> i32;
    #[managed(regexExec)]
    [status_out] LithrtRegexExecFn = fn lithrt_regex_exec(heap: *mut Heap, handle: Value, text: ObjectPtr<StringHeader>, start: u32, #[out] out: *mut Value) -> Status;
    #[managed(objectExtKeys)]
    [infallible] LithrtObjectExtKeysFn = fn lithrt_object_ext_keys(heap: *mut Heap, object: Value) -> Value;
    #[managed(valueCanonicalKey)]
    [infallible] LithrtValueCanonicalKeyFn = fn lithrt_value_canonical_key(key: Value) -> Value;
    #[managed(tableGetOrInsert)]
    [status_out] LithrtTableGetOrInsertFn = fn lithrt_table_get_or_insert(heap: *mut Heap, table: ObjectPtr<TableObject>, key: Value, value: Value, #[out] out: *mut Value) -> Status;
    [status_out] LithrtTableGetOrInsertNumberFn = fn lithrt_table_get_or_insert_number(heap: *mut Heap, table: ObjectPtr<TableObject>, key: f64, value: Value, #[out] out: *mut Value) -> Status;
    [status_out] LithrtTableGetOrInsertStringFn = fn lithrt_table_get_or_insert_string(heap: *mut Heap, table: ObjectPtr<TableObject>, key: ObjectPtr<StringHeader>, value: Value, #[out] out: *mut Value) -> Status;
    #[managed(tableCursor, "TableCursor")]
    LithrtTableCursorFn = fn lithrt_table_cursor(heap: *mut Heap, #[birth] birth: u32) -> ObjectPtr<BytesObject>;
    #[managed(tableStep)]
    [status_out] LithrtTableStepFn = fn lithrt_table_step(heap: *mut Heap, table: ObjectPtr<TableObject>, #[ts("TableCursor")] cursor: ObjectPtr<BytesObject>, #[out] out: *mut bool) -> Status;
    #[managed(tableNextKey)]
    [infallible] LithrtTableNextKeyFn = fn lithrt_table_next_key(heap: *mut Heap, table: ObjectPtr<TableObject>, #[ts("TableCursor")] cursor: ObjectPtr<BytesObject>) -> Value;
    #[managed(tableNextValue)]
    [infallible] LithrtTableNextValueFn = fn lithrt_table_next_value(heap: *mut Heap, table: ObjectPtr<TableObject>, #[ts("TableCursor")] cursor: ObjectPtr<BytesObject>) -> Value;
    #[managed(hostWrite)]
    LithrtHostWriteFn = fn lithrt_host_write(iso: *mut Isolate, stream: u32, data: *const u8, length: usize) -> Status;
    #[managed(hostWriteBytes)]
    LithrtHostWriteBytesFn = fn lithrt_host_write_bytes(iso: *mut Isolate, stream: u32, bytes: ObjectPtr<BytesObject>, offset: usize, length: usize) -> Status;
    #[managed(hostTimeNow)]
    LithrtHostTimeNowFn = fn lithrt_host_time_now() -> f64;
    #[managed(hostTimeMonotonic)]
    LithrtHostTimeMonotonicFn = fn lithrt_host_time_monotonic() -> f64;
    #[managed(hostTzOffset)]
    LithrtHostTzOffsetFn = fn lithrt_host_tz_offset(t_ms: f64) -> f64;
    #[managed(hostTzDst)]
    LithrtHostTzDstFn = fn lithrt_host_tz_dst(t_ms: f64) -> bool;
    #[managed(hostTzName)]
    LithrtHostTzNameFn = fn lithrt_host_tz_name(iso: *mut Isolate) -> ObjectPtr<StringHeader>;
    #[managed(hostArgc)]
    LithrtHostArgcFn = fn lithrt_host_argc(iso: *mut Isolate) -> u32;
    #[managed(hostArgv)]
    LithrtHostArgvFn = fn lithrt_host_argv(iso: *mut Isolate, index: u32) -> ObjectPtr<StringHeader>;
    #[managed(hostExit)]
    LithrtHostExitFn = fn lithrt_host_exit(iso: *mut Isolate, code: i32) -> ();
    #[managed(tableNew)]
    LithrtTableNewFn = fn lithrt_table_new(heap: *mut Heap, kind: TypeId, #[birth] birth: u32) -> ObjectPtr<TableObject>;
    #[managed(tableGet)]
    [infallible] LithrtTableGetFn = fn lithrt_table_get(heap: *mut Heap, table: ObjectPtr<TableObject>, key: Value) -> Value;
    #[managed(tableHas)]
    LithrtTableHasFn = fn lithrt_table_has(heap: *mut Heap, table: ObjectPtr<TableObject>, key: Value) -> bool;
    #[managed(tableSet)]
    LithrtTableSetFn = fn lithrt_table_set(heap: *mut Heap, table: ObjectPtr<TableObject>, key: Value, value: Value) -> Status;
    #[managed(tableDelete)]
    LithrtTableDeleteFn = fn lithrt_table_delete(heap: *mut Heap, table: ObjectPtr<TableObject>, key: Value) -> bool;
    #[managed(tableClear)]
    LithrtTableClearFn = fn lithrt_table_clear(heap: *mut Heap, table: ObjectPtr<TableObject>) -> ();
    #[managed(tableSize)]
    LithrtTableSizeFn = fn lithrt_table_size(heap: *mut Heap, table: ObjectPtr<TableObject>) -> u32;
    LithrtTableNextFn = fn lithrt_table_next(heap: *mut Heap, table: ObjectPtr<TableObject>, cursor: *mut TableCursor, out: *mut TableEntry) -> bool;
    // Key-specialized probes: the same hash and SameValueZero as the Value forms (-0 is +0).
    [infallible] LithrtTableGetNumberFn = fn lithrt_table_get_number(heap: *mut Heap, table: ObjectPtr<TableObject>, key: f64) -> Value;
    LithrtTableHasNumberFn = fn lithrt_table_has_number(heap: *mut Heap, table: ObjectPtr<TableObject>, key: f64) -> bool;
    LithrtTableSetNumberFn = fn lithrt_table_set_number(heap: *mut Heap, table: ObjectPtr<TableObject>, key: f64, value: Value) -> Status;
    LithrtTableDeleteNumberFn = fn lithrt_table_delete_number(heap: *mut Heap, table: ObjectPtr<TableObject>, key: f64) -> bool;
    [infallible] LithrtTableGetStringFn = fn lithrt_table_get_string(heap: *mut Heap, table: ObjectPtr<TableObject>, key: ObjectPtr<StringHeader>) -> Value;
    LithrtTableHasStringFn = fn lithrt_table_has_string(heap: *mut Heap, table: ObjectPtr<TableObject>, key: ObjectPtr<StringHeader>) -> bool;
    LithrtTableSetStringFn = fn lithrt_table_set_string(heap: *mut Heap, table: ObjectPtr<TableObject>, key: ObjectPtr<StringHeader>, value: Value) -> Status;
    LithrtTableDeleteStringFn = fn lithrt_table_delete_string(heap: *mut Heap, table: ObjectPtr<TableObject>, key: ObjectPtr<StringHeader>) -> bool;
    #[managed(timerStart, "TimerToken")]
    LithrtTimerStartFn = fn lithrt_timer_start(iso: *mut Isolate, #[ts("() => void")] closure: ObjectPtr<ClosureObject>, delay_ms: f64, repeat: bool) -> u64;
    #[managed(timerCancel)]
    LithrtTimerCancelFn = fn lithrt_timer_cancel(iso: *mut Isolate, #[ts("TimerToken")] timer: u64) -> ();
    #[managed(timerRef)]
    LithrtTimerRefFn = fn lithrt_timer_ref(iso: *mut Isolate, #[ts("TimerToken")] timer: u64, keep_alive: bool) -> ();
    #[managed(portOpen)]
    LithrtPortOpenFn = fn lithrt_port_open(iso: *mut Isolate, #[ts("(status: number, payload: unknown) => void")] closure: ObjectPtr<ClosureObject>, flags: u32) -> PortId;
    #[managed(portBind)]
    LithrtPortBindFn = fn lithrt_port_bind(iso: *mut Isolate, #[ts("number")] port: PortId, #[ts("((status: number, payload: unknown) => void) | null")] closure: ObjectPtr<ClosureObject>, flags: u32) -> Status;
    #[managed(workerStart)]
    [status_out] LithrtWorkerStartFn = fn lithrt_worker_start(iso: *mut Isolate, entry: u32, port: PortId, data: DetachedHandle, #[out] out: *mut *mut IsolateReference) -> Status;
    #[managed(workerData)]
    [value_exc_sentinel] LithrtWorkerDataFn = fn lithrt_worker_data(iso: *mut Isolate) -> Value;
    #[managed(workerPostParent)]
    LithrtWorkerPostParentFn = fn lithrt_worker_post_parent(iso: *mut Isolate, status: Status, payload: DetachedHandle) -> Status;
    #[managed(workerThreadId)]
    LithrtWorkerThreadIdFn = fn lithrt_worker_thread_id(iso: *mut Isolate) -> u32;
    #[managed(workerPost)]
    LithrtWorkerPostFn = fn lithrt_worker_post(reference: *mut IsolateReference, status: Status, payload: DetachedHandle) -> ();
    #[managed(portClose)]
    LithrtPortCloseFn = fn lithrt_port_close(iso: *mut Isolate, port: PortId) -> ();
    #[managed(portRef)]
    LithrtPortRefFn = fn lithrt_port_ref(iso: *mut Isolate, port: PortId, keep_alive: bool) -> ();
    LithrtNativeTypeFn = fn lithrt_native_type(heap: *mut Heap, name: *const u8, length: u32) -> TypeId;
    LithrtNativeNewFn = fn lithrt_native_new(heap: *mut Heap, type_id: TypeId, vtable: *const NativeVTable) -> ObjectPtr<NativeObject>;
    LithrtNativeVtableFn = fn lithrt_native_vtable(heap: *mut Heap, value: Value) -> *const NativeVTable;
    LithrtNativeFunctionNewFn = fn lithrt_native_function_new(heap: *mut Heap, native: ObjectPtr<NativeObject>) -> ObjectPtr<ClosureObject>;
    // Where `reference` stands relative to `iso`: REFERENCE_SCOPE_CURRENT / _CLOSED / _FOREIGN (types.rs).
    LithrtIsolateReferenceScopeFn = fn lithrt_isolate_reference_scope(reference: *mut IsolateReference, iso: *mut Isolate) -> u32;
    LithrtIsolateDeferUnpinFn = fn lithrt_isolate_defer_unpin(reference: *mut IsolateReference, value: Value) -> ();
    // Rust-side call of any callable with receiver `VAL_UNDEFINED`: every Rust caller (Function::call,
    // Scope::invoke_value, timers, ports, promise callbacks) invokes this-less callbacks; a method call on an object
    // goes through lithrt_reflect_call, whose MethodInfo.invoke takes the receiver itself. The native trampoline
    // ignores `this_val` (NativeCallFn has no receiver).
    [status_out] LithrtCallFn = fn lithrt_call(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>, args: *const Value, argc: u32, #[out] out: *mut Value) -> Status;
    [value_exc_sentinel] LithrtNativeClosureEntryFn = fn lithrt_native_closure_entry(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>, this_val: Value, args: *const Value, argc: u32) -> Value;
    #[managed(detachClone)]
    [status_out] LithrtDetachCloneFn = fn lithrt_detach_clone(iso: *mut Isolate, value: Value, #[out] out: *mut DetachedHandle) -> Status;
    [value_exc_sentinel] LithrtDetachedAdoptFn = fn lithrt_detached_adopt(iso: *mut Isolate, detached: DetachedHandle) -> Value;
    LithrtDetachedFreeFn = fn lithrt_detached_free(detached: DetachedHandle) -> ();
    #[managed(mathAcos)]
    LithrtMathAcosFn = fn lithrt_math_acos(value: f64) -> f64;
    #[managed(mathAcosh)]
    LithrtMathAcoshFn = fn lithrt_math_acosh(value: f64) -> f64;
    #[managed(mathAsin)]
    LithrtMathAsinFn = fn lithrt_math_asin(value: f64) -> f64;
    #[managed(mathAsinh)]
    LithrtMathAsinhFn = fn lithrt_math_asinh(value: f64) -> f64;
    #[managed(mathAtan)]
    LithrtMathAtanFn = fn lithrt_math_atan(value: f64) -> f64;
    #[managed(mathAtanh)]
    LithrtMathAtanhFn = fn lithrt_math_atanh(value: f64) -> f64;
    #[managed(mathCbrt)]
    LithrtMathCbrtFn = fn lithrt_math_cbrt(value: f64) -> f64;
    #[managed(mathCos)]
    LithrtMathCosFn = fn lithrt_math_cos(value: f64) -> f64;
    #[managed(mathCosh)]
    LithrtMathCoshFn = fn lithrt_math_cosh(value: f64) -> f64;
    #[managed(mathExp)]
    LithrtMathExpFn = fn lithrt_math_exp(value: f64) -> f64;
    #[managed(mathExpm1)]
    LithrtMathExpm1Fn = fn lithrt_math_expm1(value: f64) -> f64;
    #[managed(mathLog)]
    LithrtMathLogFn = fn lithrt_math_log(value: f64) -> f64;
    #[managed(mathLog1p)]
    LithrtMathLog1PFn = fn lithrt_math_log1p(value: f64) -> f64;
    #[managed(mathLog2)]
    LithrtMathLog2Fn = fn lithrt_math_log2(value: f64) -> f64;
    #[managed(mathLog10)]
    LithrtMathLog10Fn = fn lithrt_math_log10(value: f64) -> f64;
    #[managed(mathRound)]
    LithrtMathRoundFn = fn lithrt_math_round(value: f64) -> f64;
    #[managed(mathSign)]
    LithrtMathSignFn = fn lithrt_math_sign(value: f64) -> f64;
    #[managed(mathSin)]
    LithrtMathSinFn = fn lithrt_math_sin(value: f64) -> f64;
    #[managed(mathSinh)]
    LithrtMathSinhFn = fn lithrt_math_sinh(value: f64) -> f64;
    #[managed(mathTan)]
    LithrtMathTanFn = fn lithrt_math_tan(value: f64) -> f64;
    #[managed(mathTanh)]
    LithrtMathTanhFn = fn lithrt_math_tanh(value: f64) -> f64;
    #[managed(mathAtan2)]
    LithrtMathAtan2Fn = fn lithrt_math_atan2(left: f64, right: f64) -> f64;
    #[managed(mathPow)]
    LithrtMathPowFn = fn lithrt_math_pow(left: f64, right: f64) -> f64;
    #[managed(mathRandom)]
    LithrtMathRandomFn = fn lithrt_math_random(iso: *mut Isolate) -> f64;
    LithrtOutputFlushFn = fn lithrt_output_flush(iso: *mut Isolate) -> Status;
    LithrtConsoleLogFn = fn lithrt_console_log(iso: *mut Isolate, level: u32, line: ObjectPtr<StringHeader>) -> Status;
    LithrtValueIsFunctionFn = fn lithrt_value_is_function(heap: *mut Heap, value: Value) -> bool;
    LithrtTypeFlagsFn = fn lithrt_type_flags(heap: *mut Heap, type_id: TypeId) -> u32;
    LithrtStringIsAsciiFn = fn lithrt_string_is_ascii(heap: *mut Heap, string: ObjectPtr<StringHeader>) -> bool;
    LithrtStringFromCodesFn = fn lithrt_string_from_codes(heap: *mut Heap, codes: ObjectPtr<ObjectHeader>, start: u32, end: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringCopyUnitsFn = fn lithrt_string_copy_units(heap: *mut Heap, string: ObjectPtr<StringHeader>, start: u32, count: u32, dest: *mut u16, capacity: u32) -> Status;
    LithrtStringCopyAsciiFn = fn lithrt_string_copy_ascii(heap: *mut Heap, string: ObjectPtr<StringHeader>, start: u32, count: u32, dest: *mut u8, capacity: u32) -> Status;
    // A fresh string of `length` units whose payload the caller fills (std `str.writeAscii` / `str.writeUnits`) before it
    // is read or the next allocation; a UTF-16 one must get at least one unit >= 0x80 (std builders such as join, P-B).
    LithrtStringAllocAsciiFn = fn lithrt_string_alloc_ascii(heap: *mut Heap, length: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtStringAllocUnitsFn = fn lithrt_string_alloc_units(heap: *mut Heap, length: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    LithrtNumberAsciiFn = fn lithrt_number_ascii(value: f64, dest: *mut u8, capacity: usize) -> usize;
    LithrtArrayFillNumberFn = fn lithrt_array_fill_number(heap: *mut Heap, array: ObjectPtr<ArrayObject<JsFloat>>, value: f64, start: u32, end: u32) -> Status;
    LithrtArrayCopyOfFn = fn lithrt_array_copy_of(heap: *mut Heap, array: ObjectPtr<ObjectHeader>, start: u32, end: u32, #[birth] birth: u32) -> ObjectPtr<ObjectHeader>;
    LithrtReflectClassNameFn = fn lithrt_reflect_class_name(iso: *mut Isolate, value: Value) -> ObjectPtr<StringHeader>;
    #[managed(opaqueClassName)]
    [infallible] LithrtOpaqueClassNameFn = fn lithrt_opaque_class_name(iso: *mut Isolate, value: Value) -> Value;
    #[managed(reflectFunctionName)]
    LithrtReflectFunctionNameFn = fn lithrt_reflect_function_name(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>) -> ObjectPtr<StringHeader>;
    #[managed(reflectFunctionLength)]
    LithrtReflectFunctionLengthFn = fn lithrt_reflect_function_length(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>) -> u32;
    #[managed(reflectClassBase)]
    [infallible] LithrtReflectClassBaseFn = fn lithrt_reflect_class_base(iso: *mut Isolate, value: Value) -> Value;
    #[managed(reflectFunctionSetBound)]
    LithrtReflectFunctionSetBoundFn = fn lithrt_reflect_function_set_bound(iso: *mut Isolate, closure: ObjectPtr<ClosureObject>, key: ObjectPtr<StringHeader>, value: Value) -> bool;
    #[managed(weakIsKey)]
    LithrtWeakIsKeyFn = fn lithrt_weak_is_key(iso: *mut Isolate, value: Value) -> bool;
    #[managed(weakGet)]
    [infallible] LithrtWeakGetFn = fn lithrt_weak_get(iso: *mut Isolate, owner: Value, key: Value) -> Value;
    #[managed(weakHas)]
    LithrtWeakHasFn = fn lithrt_weak_has(iso: *mut Isolate, owner: Value, key: Value) -> bool;
    #[managed(weakPut)]
    LithrtWeakPutFn = fn lithrt_weak_put(iso: *mut Isolate, owner: Value, key: Value, value: Value) -> Status;
    #[managed(weakDelete)]
    LithrtWeakDeleteFn = fn lithrt_weak_delete(iso: *mut Isolate, owner: Value, key: Value) -> bool;
    #[managed(weakCell)]
    [infallible] LithrtWeakCellFn = fn lithrt_weak_cell(iso: *mut Isolate, object: Value, #[birth] birth: u32) -> Value;
    #[managed(weakDeref)]
    [infallible] LithrtWeakDerefFn = fn lithrt_weak_deref(iso: *mut Isolate, cell: Value) -> Value;
    #[managed(weakClearKept)]
    LithrtWeakClearKeptFn = fn lithrt_weak_clear_kept(iso: *mut Isolate) -> ();
    #[managed(weakFinAdd)]
    LithrtWeakFinAddFn = fn lithrt_weak_fin_add(iso: *mut Isolate, registry: Value, target: Value, held: Value, token: Value) -> Status;
    #[managed(weakFinRemove)]
    LithrtWeakFinRemoveFn = fn lithrt_weak_fin_remove(iso: *mut Isolate, registry: Value, token: Value) -> bool;
    #[managed(weakFinRegistry)]
    [infallible] LithrtWeakFinRegistryFn = fn lithrt_weak_fin_registry(iso: *mut Isolate) -> Value;
    #[managed(weakFinTake)]
    [infallible] LithrtWeakFinTakeFn = fn lithrt_weak_fin_take(iso: *mut Isolate) -> Value;
    // Native records of the unified weak table (gc/weak.rs) for
    // Node-API finalizers (finalize = true: delivered through take at lith-core's safe points, never from inside a release)
    // and weak napi_refs (finalize = false: get answers VAL_HOLE once the target died). add answers 0 for a non-key.
    LithrtWeakNativeAddFn = fn lithrt_weak_native_add(iso: *mut Isolate, target: Value, data: usize, finalize: bool) -> u64;
    [infallible] LithrtWeakNativeGetFn = fn lithrt_weak_native_get(iso: *mut Isolate, id: u64) -> Value;
    LithrtWeakNativeRemoveFn = fn lithrt_weak_native_remove(iso: *mut Isolate, id: u64) -> bool;
    LithrtWeakNativeTakeFn = fn lithrt_weak_native_take(iso: *mut Isolate) -> usize;
    // lith-core's Node-API state of an isolate (null until the first .node addon) and its one-shot teardown hook.
    LithrtIsolateNapiFn = fn lithrt_isolate_napi(iso: *mut Isolate) -> *mut NapiHook;
    LithrtIsolateSetNapiFn = fn lithrt_isolate_set_napi(iso: *mut Isolate, hook: *mut NapiHook) -> bool;
    LithrtValueIsBigintFn = fn lithrt_value_is_bigint(value: Value) -> bool;
    [value_exc_sentinel] LithrtBigintBoxFn = fn lithrt_bigint_box(iso: *mut Isolate, lo: u64, hi: u64) -> Value;
    [status_out] LithrtBigintRegFn = fn lithrt_bigint_reg(value: Value, #[out] out: *mut u64) -> Status;
    [status_out] LithrtBigintParseFn = fn lithrt_bigint_parse(heap: *mut Heap, string: ObjectPtr<StringHeader>, #[out] out: *mut u64) -> Status;
    [status_out] LithrtBigintFromNumberFn = fn lithrt_bigint_from_number(heap: *mut Heap, value: f64, #[out] out: *mut u64) -> Status;
    LithrtBigintToNumberFn = fn lithrt_bigint_to_number(lo: u64, hi: u64) -> f64;
    LithrtBigintToStringFn = fn lithrt_bigint_to_string(heap: *mut Heap, lo: u64, hi: u64, radix: u32, #[birth] birth: u32) -> ObjectPtr<StringHeader>;
    [status_out] LithrtBigintBinaryFn = fn lithrt_bigint_binary(heap: *mut Heap, op: u32, alo: u64, ahi: u64, blo: u64, bhi: u64, #[out] out: *mut u64) -> Status;
    [status_out] LithrtBigintUnaryFn = fn lithrt_bigint_unary(heap: *mut Heap, op: u32, lo: u64, hi: u64, #[out] out: *mut u64) -> Status;
    LithrtBigintCompareFn = fn lithrt_bigint_compare(alo: u64, ahi: u64, blo: u64, bhi: u64) -> i32;
    LithrtBigintCompareNumberFn = fn lithrt_bigint_compare_number(lo: u64, hi: u64, value: f64) -> i32;
    [status_out] LithrtBigintAsNFn = fn lithrt_bigint_as_n(heap: *mut Heap, bits: u64, signed: bool, lo: u64, hi: u64, #[out] out: *mut u64) -> Status;
    // Process-wide stabby service bridges (Tokio runtime, ring crypto provider, built-in trust roots)
    // and one-shot stabby stream/listener/datagram handoff slots shared across native archives.
    LithrtBridgeSetFn = fn lithrt_bridge_set(kind: u64, data: usize, table: usize) -> bool;
    LithrtBridgeGetFn = fn lithrt_bridge_get(kind: u64, out: *mut u64) -> bool;
    LithrtHandoffPutFn = fn lithrt_handoff_put(kind: u64, data: usize, table: usize) -> u32;
    LithrtHandoffTakeFn = fn lithrt_handoff_take(id: u32, kind: u64, out: *mut u64) -> bool;
    LithprogInitFn = fn lithprog_init(iso: *mut Isolate, entry: u32) -> Status;
    LithprogCheckpointFn = fn lithprog_checkpoint(iso: *mut Isolate) -> Status;
    LithprogReportFn = fn lithprog_report(iso: *mut Isolate, exception: Value) -> ();
}
extern "C" {
    pub static lithprog_info: ProgramInfo;
}
