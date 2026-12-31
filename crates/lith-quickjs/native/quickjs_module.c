// lith:native:quickjs: QuickJS behind a value stack, as in Lua. The caller pushes arguments, runs JavaScript and takes the
// result off the stack. No JSValue leaves this file: the other side sees numbers, strings and indices only.
//
// LITH_FAST entries work on the stack and never run JavaScript or call TypeScript; LITH_EXPORT ones may. The manifest of the
// module is made from them (native_rows.rs in crates/lith-abi). The only caller is packages/std/src/lith/quickjs, which checks indices and types.
#define LITH_MODULE lithapp_quickjs_
#include "lith.h"
#include "quickjs.h"
#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#define THREAD __declspec(thread)
#else
#include <time.h>
#define THREAD __thread
#endif

typedef LithValue Value;

// ---- engines ----

enum { OK = 0, THROWN = 1, OUT_OF_TIME = 2, OUT_OF_MEMORY = 3 };
enum { K_UNDEFINED, K_NULL, K_BOOLEAN, K_NUMBER, K_STRING, K_BIGINT, K_ARRAY, K_FUNCTION, K_OBJECT, K_PROMISE, K_BYTES, K_OTHER };

/// A JavaScript function or object that TypeScript holds. `next` chains the entries of one hash bucket, or free ones.
typedef struct { JSValue value; int count, next; } Ref;
/// A TypeScript function that JavaScript holds. `function` is not counted: its finalizer clears it.
typedef struct { void *function; } Host;
typedef struct { JSValue promise, reason; } Rejection;
typedef struct { JSValue resolve, reject; } Capability;
#define VECTOR(T) struct { T *at; int length, capacity; }

typedef struct Engine {
  JSRuntime *rt; JSContext *cx; JSClassID holder;
  Value dispatch;               // runs a function of TypeScript: (id)
  VECTOR(JSValue) stack; VECTOR(JSAtom) atoms; VECTOR(Ref) refs; VECTOR(Host) hosts; VECTOR(int) released; VECTOR(Rejection) rejections; VECTOR(Capability) promises;
  int index, buckets[256], free_ref, free_promise;
  JSClassID host_class;         // of the functions that call TypeScript
  JSValueConst *args; int argc; // of the running host function
  JSValue passed;               // the last error of TypeScript that was thrown into JavaScript
  size_t used, memory_limit, copied;
  double timeout, deadline;
  int entered, steps, raising, mismatch, exhausted, late;
} Engine;

static THREAD struct { void *isolate; VECTOR(Engine *) engines; } here;

static void *grow(void *at, int length, int *capacity, size_t size) {
  if (length < *capacity) return at;
  *capacity = *capacity ? *capacity * 2 : 16;
  at = realloc(at, (size_t)*capacity * size);
  if (!at) abort();
  return at;
}
#define PUSH(v, item) ((v).at = grow((v).at, (v).length, &(v).capacity, sizeof *(v).at), (v).at[(v).length++] = (item))

static Engine *engine(double e) {
  int i = (int)e;
  if (i < 0 || i >= here.engines.length || !here.engines.at[i]) abort();
  return here.engines.at[i];
}

// The size of each block is in front of it, so that the limit is exact and a refusal is known to be one.
#define HEAD 16
static void *allocate(void *opaque, size_t size) {
  Engine *E = opaque;
  if (size > E->memory_limit || E->used > E->memory_limit - size) { E->exhausted = 1; return NULL; }
  uint8_t *p = malloc(size + HEAD);
  if (!p) { E->exhausted = 1; return NULL; }
  memcpy(p, &size, sizeof size);
  E->used += size;
  return p + HEAD;
}
static size_t allocated(const void *p) { size_t size; memcpy(&size, (const uint8_t *)p - HEAD, sizeof size); return size; }
static void *allocate_zeroed(void *opaque, size_t count, size_t size) {
  if (size && count > SIZE_MAX / size) return NULL;
  void *p = allocate(opaque, count * size);
  return p ? memset(p, 0, count * size) : NULL;
}
static void deallocate(void *opaque, void *p) { if (p) { ((Engine *)opaque)->used -= allocated(p); free((uint8_t *)p - HEAD); } }
static void *reallocate(void *opaque, void *p, size_t size) {
  Engine *E = opaque;
  if (!p) return size ? allocate(E, size) : NULL;
  if (!size) { deallocate(E, p); return NULL; }
  size_t old = allocated(p);
  if (size > old && (size - old > E->memory_limit || E->used > E->memory_limit - (size - old))) { E->exhausted = 1; return NULL; }
  uint8_t *moved = realloc((uint8_t *)p - HEAD, size + HEAD);
  if (!moved) { E->exhausted = 1; return NULL; }
  memcpy(moved, &size, sizeof size);
  E->used += size - old;
  return moved + HEAD;
}

static double now(void) {
#ifdef _WIN32
  return (double)GetTickCount64();
#else
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
#endif
}
static int interrupt(JSContext *cx, void *opaque) {
  (void)cx;
  Engine *E = opaque;
  if (!E->deadline || now() < E->deadline) return 0;
  E->late = 1;
  return 1;
}

static void put(Engine *E, JSValue v) {
  if (JS_IsException(v)) { JS_FreeValue(E->cx, JS_GetException(E->cx)); v = JS_UNDEFINED; }
  PUSH(E->stack, v);
}
static JSValue pop(Engine *E) { if (!E->stack.length) abort(); return E->stack.at[--E->stack.length]; }
static JSValue top(Engine *E) { if (!E->stack.length) abort(); return E->stack.at[E->stack.length - 1]; }
static void cut(Engine *E, int length) { while (E->stack.length > length) JS_FreeValue(E->cx, pop(E)); }

static JSAtom atom(Engine *E, double key) { return E->atoms.at[(int)key]; }

/// Entering JavaScript. The outermost entry says how much of the thread's stack is left: half of it, so that a function of ours called from the deepest JavaScript still has room.
static void enter(Engine *E, void *isolate) {
  if (E->entered++) return;
  uintptr_t here_ = (uintptr_t)&isolate, limit = LITH_FIELD(uintptr_t, isolate, Isolate, stack_limit), room = here_ > limit ? (here_ - limit) / 2 : 0;
  JS_UpdateStackTop(E->rt);
  JS_SetMaxStackSize(E->rt, room > (1u << 20) ? 1u << 20 : room > 4096 ? room : 4096);
}
static void leave(Engine *E) { E->entered--; }
/// Whether QuickJS threw this because an allocation was refused. JavaScript cannot catch that. It is null when there is no room for the error either.
static bool is_refusal(JSValueConst thrown) { return JS_IsUncatchableError(thrown) || JS_IsNull(thrown); }
/// The end of a step that can throw: its status. What was thrown is on the stack.
static int status(Engine *E, int failed) {
  int s = OK;
  if (failed) {
    JSValue thrown = JS_GetException(E->cx);
    s = E->late ? OUT_OF_TIME : E->exhausted && is_refusal(thrown) ? OUT_OF_MEMORY : THROWN;
    PUSH(E->stack, thrown);
  }
  E->exhausted = 0; // QuickJS itself can go on after a refused allocation
  return s;
}
/// Counts what is copied to the program, which is in none of QuickJS's own accounts: OK, or the limit that it has reached.
static int spend(Engine *E, size_t bytes) {
  E->copied += bytes;
  E->steps += 1 + (int)(bytes >> 10);
  if (E->steps >= 64) {
    E->steps = 0;
    if (E->deadline && now() >= E->deadline) E->late = 1;
  }
  return E->late ? OUT_OF_TIME : E->copied > E->memory_limit ? OUT_OF_MEMORY : OK;
}
/// Before a value is read out of another one: the program needs at least a slot for it.
#define SPEND() do { int s_ = spend(E, 16); if (s_) { PUSH(E->stack, JS_UNDEFINED); return s_; } } while (0)
/// The status of an operation whose arguments did not fit into memory, or OK.
static int refused(Engine *E) {
  if (!E->exhausted) return OK;
  E->exhausted = 0;
  PUSH(E->stack, JS_UNDEFINED);
  return OUT_OF_MEMORY;
}
/// `status` of an operation with a result, which goes onto the stack instead of an error.
static int finish(Engine *E, JSValue v) {
  int s = status(E, JS_IsException(v));
  if (s == OK) PUSH(E->stack, v);
  return s;
}

// ---- functions of TypeScript in JavaScript ----

static void host_finalizer(JSRuntime *rt, JSValueConst v) {
  Engine *E = JS_GetRuntimeOpaque(rt);
  int id = (int)(intptr_t)JS_GetOpaque(v, E->holder) - 1;
  if (id < 0) return;
  E->hosts.at[id].function = NULL;
  PUSH(E->released, id);
}
static JSValue host_call(JSContext *cx, JSValueConst this_, int argc, JSValueConst *argv, int id, JSValueConst *data) {
  (void)this_; (void)data;
  Engine *E = JS_GetContextOpaque(cx);
  JSValueConst *args = E->args;
  int outer = E->argc, base = E->stack.length;
  E->args = argv; E->argc = argc;
  Value in = lith_value(id), out = LITH_VAL_UNDEFINED;
  // The dispatcher catches everything. A failure can only be the stack of the thread.
  uint32_t failed = lithrt_call(here.isolate, lith_pointer(E->dispatch), &in, 1, &out);
  E->args = args; E->argc = outer;
  if (failed) { lithrt_isolate_set_exception(here.isolate, LITH_VAL_HOLE); cut(E, base); return JS_ThrowRangeError(cx, "Maximum call stack size exceeded"); }
  JSValue result = E->stack.length > base ? pop(E) : JS_UNDEFINED;
  cut(E, base);
  if (E->raising) { E->raising = 0; return JS_Throw(cx, result); }
  return result;
}

static void track(JSContext *cx, JSValueConst promise, JSValueConst reason, bool handled, void *opaque) {
  Engine *E = opaque;
  if (!handled) { Rejection r = { JS_DupValue(cx, promise), JS_DupValue(cx, reason) }; PUSH(E->rejections, r); return; }
  for (int i = 0; i < E->rejections.length; i++) {
    if (JS_VALUE_GET_PTR(E->rejections.at[i].promise) != JS_VALUE_GET_PTR(promise)) continue;
    JS_FreeValue(cx, E->rejections.at[i].promise); JS_FreeValue(cx, E->rejections.at[i].reason);
    memmove(E->rejections.at + i, E->rejections.at + i + 1, (size_t)(--E->rejections.length - i) * sizeof(Rejection));
    return;
  }
}

static void destroy(int index) {
  Engine *E = here.engines.at[index];
  JSContext *cx = E->cx;
  cut(E, 0);
  JS_SetHostPromiseRejectionTracker(E->rt, NULL, NULL);
  for (int i = 0; i < E->atoms.length; i++) JS_FreeAtom(cx, E->atoms.at[i]);
  for (int i = 0; i < E->refs.length; i++) if (E->refs.at[i].count) JS_FreeValue(cx, E->refs.at[i].value);
  for (int i = 0; i < E->rejections.length; i++) { JS_FreeValue(cx, E->rejections.at[i].promise); JS_FreeValue(cx, E->rejections.at[i].reason); }
  for (int i = 0; i < E->promises.length; i++) { JS_FreeValue(cx, E->promises.at[i].resolve); JS_FreeValue(cx, E->promises.at[i].reject); }
  JS_FreeValue(cx, E->passed);
  JS_FreeContext(cx);
  JS_FreeRuntime(E->rt);
  free(E->stack.at); free(E->atoms.at); free(E->refs.at); free(E->hosts.at); free(E->released.at); free(E->rejections.at); free(E->promises.at);
  lithrt_gc_release(here.isolate, E->dispatch);
  free(E);
  here.engines.at[index] = NULL;
}
/// The end of the thread's isolate: engines that were never closed go with it.
static void teardown(uint64_t id) {
  (void)id;
  for (int i = 0; i < here.engines.length; i++) if (here.engines.at[i]) destroy(i);
  free(here.engines.at);
  memset(&here, 0, sizeof here);
}

// ---- strings ----

static JSValue to_js(Engine *E, Value v) {
  void *heap = lithrt_isolate_heap(here.isolate), *string = lith_pointer(v);
  uint32_t n = LITH_FIELD(uint32_t, string, StringHeader, length);
  uint16_t fixed[128], *units = fixed;
  bool ascii = lithrt_string_is_ascii(heap, string);
  size_t size = ascii ? n : (size_t)n * 2;
  if (size > sizeof fixed && !(units = malloc(size))) abort();
  JSValue s;
  if (ascii) { lithrt_string_copy_ascii(heap, string, 0, n, (uint8_t *)units, n); s = JS_NewStringLen(E->cx, (const char *)units, n); }
  else { lithrt_string_copy_units(heap, string, 0, n, units, n); s = JS_NewStringUTF16(E->cx, units, n); }
  if (units != fixed) free(units);
  return s;
}
/// Any value as a string of ours, or `undefined` when it has none.
static Value from_js(Engine *E, JSValueConst v) {
  void *heap = lithrt_isolate_heap(here.isolate);
  size_t n;
  const uint16_t *units = JS_ToCStringLenUTF16(E->cx, &n, v);
  if (!units) { JS_FreeValue(E->cx, JS_GetException(E->cx)); return LITH_VAL_UNDEFINED; }
  Value s = (Value)(uintptr_t)lithrt_string_from_utf16(heap, units, (uint32_t)n, 0);
  JS_FreeCStringUTF16(E->cx, units);
  return s;
}
/// A copy with a NUL at its end, for names and source text.
static char *utf8(Engine *E, Value v, size_t *length) {
  JSValue s = to_js(E, v);
  const char *text = JS_ToCStringLen(E->cx, length, s);
  char *copy = text ? malloc(*length + 1) : NULL;
  if (copy) memcpy(copy, text, *length + 1);
  if (text) JS_FreeCString(E->cx, text); else JS_FreeValue(E->cx, JS_GetException(E->cx));
  JS_FreeValue(E->cx, s);
  return copy;
}

// ---- entries ----

#define E_ (void)isolate; Engine *E = engine(e)
#define F_ (void)failed; Engine *E = engine(e)

/// (dispatch, memory limit or 0, time limit or 0): the index of a new engine, or -1.
LITH_EXPORT(number, create, (callback, dispatch), (number, memory_limit), (number, timeout)) {
  if (!here.isolate) {
    here.isolate = isolate;
    lithrt_isolate_on_teardown(isolate, teardown);
  }
  Engine *E = calloc(1, sizeof *E);
  if (!E) return -1;
  double memory = memory_limit;
  E->memory_limit = memory > 0 ? (size_t)memory : SIZE_MAX / 2;
  E->timeout = timeout;
  E->passed = JS_UNDEFINED;
  E->free_ref = E->free_promise = -1;
  for (int i = 0; i < 256; i++) E->buckets[i] = -1;
  static const JSMallocFunctions memory_functions = { allocate_zeroed, allocate, deallocate, reallocate, allocated };
  E->rt = JS_NewRuntime2(&memory_functions, E);
  if (!E->rt) { free(E); return -1; }
  JS_SetRuntimeOpaque(E->rt, E);
  E->cx = JS_NewContext(E->rt);
  static const JSClassDef holder = { "Function", .finalizer = host_finalizer };
  JS_NewClassID(E->rt, &E->holder);
  if (!E->cx || JS_NewClass(E->rt, E->holder, &holder)) { if (E->cx) JS_FreeContext(E->cx); JS_FreeRuntime(E->rt); free(E); return -1; }
  E->dispatch = dispatch;
  lithrt_gc_retain(E->dispatch);
  JS_SetContextOpaque(E->cx, E);
  JS_SetInterruptHandler(E->rt, interrupt, E);
  JS_SetHostPromiseRejectionTracker(E->rt, track, E);
  E->exhausted = 0;
  while (E->index < here.engines.length && here.engines.at[E->index]) E->index++;
  if (E->index == here.engines.length) PUSH(here.engines, E);
  here.engines.at[E->index] = E;
  return E->index;
}
LITH_EXPORT(void, close, (number, e)) { E_; if (E->entered) abort(); destroy((int)e); }
LITH_FAST(number, memory, (number, e)) { F_; return (double)E->used; }
LITH_FAST(number, depth, (number, e)) { F_; return E->stack.length; }
/// An operation begins: the limits hold from here to the last value that is taken of its result.
LITH_FAST(void, begin, (number, e)) { F_; E->deadline = E->timeout ? now() + E->timeout : 0; E->copied = 0; E->steps = E->late = E->exhausted = 0; }
/// Whether an allocation was refused since the last question.
LITH_FAST(boolean, refused, (number, e)) { F_; int was = E->exhausted; E->exhausted = 0; return was; }

/// The index that stands for a property name.
LITH_EXPORT(number, key, (number, e), (string, name_value)) {
  E_;
  JSValue name = to_js(E, name_value);
  JSAtom a = JS_ValueToAtom(E->cx, name);
  JS_FreeValue(E->cx, name);
  PUSH(E->atoms, a);
  return E->atoms.length - 1;
}

LITH_FAST(void, push_undefined, (number, e)) { F_; put(E, JS_UNDEFINED); }
LITH_FAST(void, push_null, (number, e)) { F_; put(E, JS_NULL); }
LITH_FAST(void, push_boolean, (number, e), (boolean, v)) { F_; put(E, JS_NewBool(E->cx, v)); }
LITH_FAST(void, push_number, (number, e), (number, v)) { F_; put(E, JS_NewNumber(E->cx, v)); }
LITH_EXPORT(void, push_string, (number, e), (string, text)) { E_; put(E, to_js(E, text)); }
LITH_EXPORT(void, push_bytes, (number, e), (bytes, from)) {
  E_;
  put(E, JS_NewUint8ArrayCopy(E->cx, from.data, from.length));
}
LITH_FAST(void, new_object, (number, e)) { F_; put(E, JS_NewObject(E->cx)); }
LITH_FAST(void, new_array, (number, e)) { F_; put(E, JS_NewArray(E->cx)); }
/// The value on the stack becomes a property of the new object below it. The object is ours, so no setter runs.
static void define(Engine *E, int failed) { if (failed < 0) JS_FreeValue(E->cx, JS_GetException(E->cx)); }
LITH_FAST(void, set_field, (number, e), (number, key)) { F_; JSValue v = pop(E); define(E, JS_DefinePropertyValue(E->cx, top(E), atom(E, key), v, JS_PROP_C_W_E)); }
LITH_FAST(void, set_index, (number, e), (number, index)) { F_; JSValue v = pop(E); define(E, JS_DefinePropertyValueUint32(E->cx, top(E), (uint32_t)index, v, JS_PROP_C_W_E)); }
LITH_EXPORT(void, set_named, (number, e), (string, name_value)) {
  E_;
  JSValue v = pop(E), name = to_js(E, name_value);
  JSAtom a = JS_ValueToAtom(E->cx, name);
  JS_FreeValue(E->cx, name);
  define(E, JS_DefinePropertyValue(E->cx, top(E), a, v, JS_PROP_C_W_E));
  JS_FreeAtom(E->cx, a);
}

LITH_FAST(number, kind, (number, e)) {
  F_;
  JSValue v = top(E);
  if (JS_IsNumber(v)) return K_NUMBER;
  if (JS_IsString(v)) return K_STRING;
  if (JS_IsUndefined(v)) return K_UNDEFINED;
  if (JS_IsNull(v)) return K_NULL;
  if (JS_IsBool(v)) return K_BOOLEAN;
  if (JS_IsBigInt(v)) return K_BIGINT;
  if (!JS_IsObject(v)) return K_OTHER;
  if (JS_IsFunction(E->cx, v)) return K_FUNCTION;
  if (JS_IsArray(v)) return K_ARRAY;
  if (JS_IsPromise(v)) return K_PROMISE;
  if (JS_GetTypedArrayType(v) == JS_TYPED_ARRAY_UINT8) return K_BYTES;
  return K_OBJECT;
}
/// Whether a taken value had another type since the last question.
LITH_FAST(boolean, mismatched, (number, e)) { F_; int m = E->mismatch; E->mismatch = 0; return m; }
LITH_FAST(number, take_number, (number, e)) {
  F_;
  JSValue v = top(E);
  double d = NAN;
  if (!JS_IsNumber(v)) { E->mismatch = 1; return d; }
  JS_ToFloat64(E->cx, &d, pop(E));
  return d;
}
LITH_FAST(boolean, take_boolean, (number, e)) { F_; if (!JS_IsBool(top(E))) { E->mismatch = 1; return false; } return JS_VALUE_GET_BOOL(pop(E)); }
LITH_EXPORT(optional_string, take_string, (number, e)) {
  E_;
  JSValue v = top(E);
  if (!JS_IsString(v)) return LITH_VAL_UNDEFINED;
  Value s = from_js(E, v);
  if (s == LITH_VAL_UNDEFINED) return s;
  spend(E, (size_t)LITH_FIELD(uint32_t, lith_pointer(s), StringHeader, length) * 2);
  JS_FreeValue(E->cx, pop(E));
  return s;
}
LITH_FAST(number, bytes_length, (number, e)) { F_; size_t n = 0; if (!JS_GetUint8Array(E->cx, &n, top(E))) JS_FreeValue(E->cx, JS_GetException(E->cx)); return (double)n; }
LITH_EXPORT(void, take_bytes, (number, e), (bytes, into)) {
  E_;
  size_t n = 0;
  const uint8_t *from = JS_GetUint8Array(E->cx, &n, top(E));
  if (!from) JS_FreeValue(E->cx, JS_GetException(E->cx));
  else if (n && n == into.length) memcpy(into.data, from, n);
  spend(E, n);
  JS_FreeValue(E->cx, pop(E));
}
LITH_FAST(void, drop, (number, e)) { F_; JS_FreeValue(E->cx, pop(E)); }
LITH_FAST(void, cut, (number, e), (number, depth)) { F_; cut(E, (int)depth); }
LITH_FAST(number, length, (number, e)) { F_; int64_t n = -1; if (!JS_IsArray(top(E)) || JS_GetLength(E->cx, top(E), &n)) return -1; return (double)n; }
/// Pushes a property of the value on the stack. A getter or a proxy runs JavaScript.
LITH_EXPORT(number, get_field, (number, e), (number, key)) { E_; SPEND(); enter(E, isolate); int s = finish(E, JS_GetProperty(E->cx, top(E), atom(E, key))); leave(E); return s; }
LITH_EXPORT(number, get_index, (number, e), (number, index)) { E_; SPEND(); enter(E, isolate); int s = finish(E, JS_GetPropertyUint32(E->cx, top(E), (uint32_t)index)); leave(E); return s; }
LITH_EXPORT(number, get_named, (number, e), (string, name_value)) {
  E_;
  SPEND();
  JSValue name = to_js(E, name_value);
  JSAtom a = JS_ValueToAtom(E->cx, name);
  JS_FreeValue(E->cx, name);
  enter(E, isolate);
  int s = finish(E, JS_GetProperty(E->cx, top(E), a));
  leave(E);
  JS_FreeAtom(E->cx, a);
  return s;
}
/// Pushes an array with the names of the value's own enumerable properties.
LITH_EXPORT(number, own_keys, (number, e)) {
  E_;
  JSPropertyEnum *names;
  uint32_t n;
  enter(E, isolate);
  int failed = JS_GetOwnPropertyNames(E->cx, &names, &n, top(E), JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY), s;
  if (failed) s = status(E, 1);
  else {
    JSValue list = JS_NewArray(E->cx);
    for (uint32_t i = 0; i < n && !JS_IsException(list); i++) define(E, JS_DefinePropertyValueUint32(E->cx, list, i, JS_AtomToString(E->cx, names[i].atom), JS_PROP_C_W_E));
    JS_FreePropertyEnum(E->cx, names, n);
    s = finish(E, list);
  }
  leave(E);
  return s;
}

// ---- references ----

static int bucket(JSValueConst v) { uintptr_t p = (uintptr_t)JS_VALUE_GET_PTR(v); return (int)((p >> 4 ^ p >> 12) & 255); }
/// Takes a function or an object off the stack and keeps it: the same index for the same object, once more for each time.
LITH_FAST(number, hold, (number, e)) {
  F_;
  JSValue v = pop(E);
  int *head = &E->buckets[bucket(v)];
  for (int i = *head; i >= 0; i = E->refs.at[i].next) if (JS_VALUE_GET_PTR(E->refs.at[i].value) == JS_VALUE_GET_PTR(v)) {
    E->refs.at[i].count++;
    JS_FreeValue(E->cx, v);
    return i;
  }
  int i = E->free_ref;
  Ref r = { v, 1, *head };
  if (i >= 0) { E->free_ref = E->refs.at[i].next; E->refs.at[i] = r; } else { i = E->refs.length; PUSH(E->refs, r); }
  return *head = i;
}
LITH_FAST(void, release, (number, e), (number, reference)) {
  F_;
  int i = (int)reference, *link = &E->buckets[bucket(E->refs.at[i].value)];
  if (--E->refs.at[i].count) return;
  while (*link != i) link = &E->refs.at[*link].next;
  *link = E->refs.at[i].next;
  JSValue v = E->refs.at[i].value;
  E->refs.at[i].next = E->free_ref;
  E->free_ref = i;
  JS_FreeValue(E->cx, v);
}
LITH_FAST(void, push_ref, (number, e), (number, reference)) { F_; put(E, JS_DupValue(E->cx, E->refs.at[(int)reference].value)); }

/// Pushes the JavaScript function that calls TypeScript's function `id`: the one there is, or a new one.
LITH_FAST(void, push_host, (number, e), (number, id)) {
  F_;
  int i = (int)id;
  while (E->hosts.length <= i) { Host none = { NULL }; PUSH(E->hosts, none); }
  if (E->hosts.at[i].function) { put(E, JS_DupValue(E->cx, JS_MKPTR(JS_TAG_OBJECT, E->hosts.at[i].function))); return; }
  JSValue holder = JS_NewObjectClass(E->cx, (int)E->holder);
  if (JS_IsException(holder)) { put(E, holder); return; }
  JS_SetOpaque(holder, (void *)(intptr_t)(i + 1));
  JSValue f = JS_NewCFunctionData(E->cx, host_call, 0, i, 1, (JSValueConst *)&holder);
  JS_FreeValue(E->cx, holder);
  if (!JS_IsException(f)) { E->hosts.at[i].function = JS_VALUE_GET_PTR(f); E->host_class = JS_GetClassID(f); }
  put(E, f);
}
/// The function of TypeScript that the value on the stack stands for, or -1.
LITH_FAST(number, host_id, (number, e)) {
  F_;
  if (!E->host_class || JS_GetClassID(top(E)) != E->host_class) return -1;
  void *p = JS_VALUE_GET_PTR(top(E));
  for (int i = 0; i < E->hosts.length; i++) if (E->hosts.at[i].function == p) return i;
  return -1;
}
/// The next function of TypeScript that JavaScript has let go of, or -1.
LITH_FAST(number, next_released, (number, e)) { F_; return E->released.length ? E->released.at[--E->released.length] : -1; }
LITH_FAST(void, push_argument, (number, e), (number, index)) { F_; int i = (int)index; put(E, i < E->argc ? JS_DupValue(E->cx, E->args[i]) : JS_UNDEFINED); }

// ---- running ----

/// (engine, code, file name): the value of a script.
LITH_EXPORT(number, evaluate, (number, e), (string, source), (string, file_name)) {
  E_;
  size_t n, m;
  char *code = utf8(E, source, &n), *file = utf8(E, file_name, &m);
  int s;
  enter(E, isolate);
  if (!code || !file) { E->exhausted = 1; s = refused(E); }
  else s = finish(E, JS_Eval(E->cx, code, n, file, JS_EVAL_TYPE_GLOBAL));
  leave(E);
  free(code); free(file);
  return s;
}
/// (engine, function, receiver or -1, argument count). The arguments leave the stack before the call, which may use it.
LITH_EXPORT(number, call, (number, e), (number, callee), (number, self_reference), (number, count)) {
  E_;
  int argc = (int)count, receiver = (int)self_reference;
  JSValue few[8], *argv = argc > 8 ? malloc((size_t)argc * sizeof *argv) : few;
  if (!argv) abort();
  for (int i = argc; i-- > 0;) argv[i] = pop(E);
  JSValue f = JS_DupValue(E->cx, E->refs.at[(int)callee].value), self = receiver < 0 ? JS_UNDEFINED : JS_DupValue(E->cx, E->refs.at[receiver].value);
  enter(E, isolate);
  int s = refused(E);
  if (s == OK) s = finish(E, JS_Call(E->cx, f, self, argc, (JSValueConst *)argv));
  leave(E);
  for (int i = 0; i < argc; i++) JS_FreeValue(E->cx, argv[i]);
  JS_FreeValue(E->cx, f); JS_FreeValue(E->cx, self);
  if (argv != few) free(argv);
  return s;
}
LITH_EXPORT(number, set_global, (number, e), (string, name_value)) {
  E_;
  int full = refused(E);
  if (full) { JS_FreeValue(E->cx, pop(E)); return full; }
  JSValue global = JS_GetGlobalObject(E->cx), v = pop(E), name = to_js(E, name_value);
  JSAtom a = JS_ValueToAtom(E->cx, name);
  JS_FreeValue(E->cx, name);
  int s = status(E, JS_DefinePropertyValue(E->cx, global, a, v, JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE | JS_PROP_THROW) < 0);
  JS_FreeAtom(E->cx, a);
  JS_FreeValue(E->cx, global);
  return s;
}
/// Whether microtasks are due, or a rejection that nothing handles.
LITH_FAST(boolean, jobs_pending, (number, e)) { F_; return E->rejections.length || JS_IsJobPending(E->rt); }
/// Runs the microtasks that are due, up to the first that fails.
LITH_EXPORT(number, run_jobs, (number, e)) {
  E_;
  JSContext *cx;
  int r;
  enter(E, isolate);
  while ((r = JS_ExecutePendingJob(E->rt, &cx)) > 0);
  int s = status(E, r < 0);
  leave(E);
  return s;
}

// ---- errors ----

/// The value on the stack is thrown when the running host function returns.
LITH_FAST(void, raise, (number, e)) { F_; E->raising = 1; }
/// (engine, name, message): an error of the class with that name, or a plain one that says it.
LITH_EXPORT(void, push_error, (number, e), (string, name_value), (string, text)) {
  E_;
  size_t n, m;
  char *name = utf8(E, name_value, &n), *message = utf8(E, text, &m);
  if (!name || !message) { free(name); free(message); put(E, JS_UNDEFINED); return; }
  JSContext *cx = E->cx;
  if (!strcmp(name, "TypeError")) JS_ThrowTypeError(cx, "%s", "");
  else if (!strcmp(name, "RangeError")) JS_ThrowRangeError(cx, "%s", "");
  else if (!strcmp(name, "SyntaxError")) JS_ThrowSyntaxError(cx, "%s", "");
  else if (!strcmp(name, "ReferenceError")) JS_ThrowReferenceError(cx, "%s", "");
  else { JSValue plain = JS_NewError(cx); if (strcmp(name, "Error")) define(E, JS_DefinePropertyValueStr(cx, plain, "name", JS_NewStringLen(cx, name, n), JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE)); JS_Throw(cx, plain); }
  JSValue error = JS_GetException(cx);
  // Set it here: the functions above cut long texts
  define(E, JS_DefinePropertyValueStr(cx, error, "message", JS_NewStringLen(cx, message, m), JS_PROP_CONFIGURABLE | JS_PROP_WRITABLE));
  free(name); free(message);
  JS_FreeValue(cx, E->passed);
  E->passed = JS_DupValue(cx, error);
  put(E, error);
}
/// Whether the value on the stack is the error that `push_error` made last.
LITH_FAST(boolean, passed, (number, e)) { F_; return JS_IsObject(top(E)) && JS_IsObject(E->passed) && JS_VALUE_GET_PTR(top(E)) == JS_VALUE_GET_PTR(E->passed); }
LITH_FAST(boolean, is_error, (number, e)) { F_; return JS_IsError(top(E)); }
/// (engine, name): a property of the error on the stack as text, or the text of any value when the name is empty.
LITH_EXPORT(optional_string, error_text, (number, e), (string, name_value)) {
  E_;
  size_t n;
  char *name = utf8(E, name_value, &n);
  enter(E, isolate);
  JSValue v = name && *name ? JS_GetPropertyStr(E->cx, top(E), name) : JS_DupValue(E->cx, top(E));
  Value s = JS_IsException(v) || (name && *name && !JS_IsString(v)) ? LITH_VAL_UNDEFINED : from_js(E, v);
  if (JS_IsException(v)) JS_FreeValue(E->cx, JS_GetException(E->cx)); else JS_FreeValue(E->cx, v);
  leave(E);
  free(name);
  return s;
}
/// Pushes the reason of a rejection that nothing handles.
LITH_FAST(boolean, take_rejection, (number, e)) {
  F_;
  if (!E->rejections.length) return false;
  Rejection r = E->rejections.at[0];
  memmove(E->rejections.at, E->rejections.at + 1, (size_t)--E->rejections.length * sizeof r);
  JS_FreeValue(E->cx, r.promise);
  put(E, r.reason);
  return true;
}

// ---- promises ----

/// Pushes a new promise: the index to settle it with, or -1.
LITH_FAST(number, push_promise, (number, e)) {
  F_;
  JSValue f[2], p = JS_NewPromiseCapability(E->cx, f);
  if (JS_IsException(p)) { put(E, p); return -1; }
  put(E, p);
  Capability c = { f[0], f[1] };
  int i = E->free_promise;
  if (i >= 0) { E->free_promise = JS_VALUE_GET_INT(E->promises.at[i].reject); E->promises.at[i] = c; return i; }
  PUSH(E->promises, c);
  return E->promises.length - 1;
}
/// (engine, promise, rejected): settles it with the value on the stack. Resolving reads `then`, which can be a getter.
LITH_EXPORT(number, settle, (number, e), (number, promise), (number, rejected)) {
  E_;
  int i = (int)promise;
  Capability c = E->promises.at[i];
  JSValue v = pop(E);
  E->promises.at[i].resolve = JS_UNDEFINED;
  E->promises.at[i].reject = JS_NewInt32(E->cx, E->free_promise);
  E->free_promise = i;
  enter(E, isolate);
  int s = finish(E, JS_Call(E->cx, rejected ? c.reject : c.resolve, JS_UNDEFINED, 1, (JSValueConst *)&v));
  leave(E);
  JS_FreeValue(E->cx, v); JS_FreeValue(E->cx, c.resolve); JS_FreeValue(E->cx, c.reject);
  return s;
}
/// Takes a promise and the two functions above it off the stack: they are called when it settles.
LITH_EXPORT(number, then, (number, e)) {
  E_;
  JSValue f[2];
  f[1] = pop(E); f[0] = pop(E);
  JSValue p = pop(E);
  enter(E, isolate);
  int s = finish(E, JS_PromiseThen(E->cx, p, f[0], f[1]));
  leave(E);
  JS_FreeValue(E->cx, p); JS_FreeValue(E->cx, f[0]); JS_FreeValue(E->cx, f[1]);
  return s;
}
