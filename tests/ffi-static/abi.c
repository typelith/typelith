// (e2e-ffi.test.mjs): C functions whose prototypes the old 8 x u64 + 8 x f64 call shape could not express.
#include <stdint.h>

// 14 mixed arguments: both register files exhausted, the rest on the stack, narrow integers among them.
double lith_ffi_mix(int32_t a, double b, int8_t c, float d, int64_t e, int16_t f, double g, uint32_t h, double i,
                    int32_t j, float k, uint8_t l, double m, int64_t n) {
  return a + b + c + d + (double)e + f + g + h + i + j + k + l + m + (double)n;
}

// Narrow results come back extended by their own signedness.
int8_t lith_ffi_neg8(int8_t x) { return (int8_t)-x; }
uint16_t lith_ffi_wrap16(uint16_t x) { return (uint16_t)(x + 1); }

// A callback called synchronously, twice, with mixed parameter classes.
int32_t lith_ffi_apply(int32_t (*f)(int32_t, double, int64_t), int32_t x) {
  return f(x, 0.5, -7) + f(x + 1, 1.5, 9);
}

// A callback returning a 64-bit value and a pointer.
int64_t lith_ffi_apply64(int64_t (*f)(const char *), const char *s) { return f(s) * 2; }

// (fnptr.ts): a COM-shaped object, `struct { const Vtbl *vtbl; ... }`, whose methods are only reachable through
// its vtable's slots ((*obj.vtbl)[k]), the shape lith bindgen's .winmd projection calls through fromPointer.
#include <stdlib.h>
typedef struct Counter Counter;
typedef struct {
  uint32_t (*add_ref)(Counter *self);
  uint32_t (*release)(Counter *self);
  int32_t (*add)(Counter *self, int32_t by, double scale);
  int64_t (*visit)(Counter *self, int64_t (*f)(int32_t, int64_t), int32_t times);
} CounterVtbl;
struct Counter {
  const CounterVtbl *vtbl;
  uint32_t refs;
  int32_t value;
};
static uint32_t counter_add_ref(Counter *self) { return ++self->refs; }
static uint32_t counter_release(Counter *self) {
  uint32_t left = --self->refs;
  if (left == 0) free(self);
  return left;
}
static int32_t counter_add(Counter *self, int32_t by, double scale) { return self->value += (int32_t)(by * scale); }
static int64_t counter_visit(Counter *self, int64_t (*f)(int32_t, int64_t), int32_t times) {
  int64_t acc = 0;
  for (int32_t i = 0; i < times; i++) acc = f(self->value + i, acc);
  return acc;
}
static const CounterVtbl COUNTER_VTBL = { counter_add_ref, counter_release, counter_add, counter_visit };
Counter *lith_ffi_counter_new(int32_t start) {
  Counter *c = malloc(sizeof *c);
  c->vtbl = &COUNTER_VTBL;
  c->refs = 1;
  c->value = start;
  return c;
}
// A plain C function pointer handed out by the library.
static int32_t scaled(int32_t x, int32_t k) { return x * k; }
int32_t (*lith_ffi_scaler(void))(int32_t, int32_t) { return scaled; }

// Scalar conversions (scalars.ts). plain char is signed or unsigned by the target, so the C compiler is the oracle:
// each lith_ffi_c_* function does in C what the compiled call has to do.
#include <stdarg.h>
int32_t lith_ffi_c_char(int32_t x) { char c = (char)x; return c; }
int32_t lith_ffi_char_arg(char c) { return c; }
char lith_ffi_char_ret(int32_t x) { return (char)x; }
int32_t lith_ffi_va_int(int32_t n, ...) {
  va_list ap;
  va_start(ap, n);
  int32_t v = 0;
  for (int32_t i = 0; i < n; i++) v = va_arg(ap, int);
  va_end(ap);
  return v;
}
double lith_ffi_va_double(int32_t n, ...) {
  va_list ap;
  va_start(ap, n);
  double v = 0;
  for (int32_t i = 0; i < n; i++) v = va_arg(ap, double);
  va_end(ap);
  return v;
}
int32_t lith_ffi_char_callback(char (*f)(char), int32_t x) { return f((char)x); }
// Calls a callback of one narrow parameter with all of x in the argument's register: the bits above the parameter are
// undefined in AAPCS64, so a caller may leave anything there.
int32_t lith_ffi_dirty_callback(void *f, int32_t x) { return ((int32_t (*)(int32_t))f)(x); }
int64_t lith_ffi_i64(int64_t x) { return x; }
int32_t lith_ffi_visit_i64(int64_t (*f)(int32_t)) { return f(1) == 0; }
int32_t lith_ffi_visit_pointer(void *(*f)(int32_t)) { return f(1) == NULL; }
