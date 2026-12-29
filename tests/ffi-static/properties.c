// Property attributes and UTF-16 keys as Node-API calls see them: report() returns one line per step, the same in Node.
#define NAPI_VERSION 8
#include <node_api.h>
#include <math.h>
#include <stdarg.h>
#include <stdio.h>

static char text[8192];
static int used;
static void say(const char* format, ...) {
  va_list args;
  va_start(args, format);
  used += vsnprintf(text + used, sizeof text - used, format, args);
  va_end(args);
}
static napi_value num(napi_env env, double n) {
  napi_value v;
  napi_create_double(env, n, &v);
  return v;
}
static napi_value key(napi_env env, const char16_t* units, size_t length) {
  napi_value v;
  napi_create_string_utf16(env, units, length, &v);
  return v;
}
// The status of a call; an exception it left is cleared.
static int done(napi_env env, napi_status status) {
  bool pending = false;
  napi_value exception;
  napi_is_exception_pending(env, &pending);
  if (pending) napi_get_and_clear_last_exception(env, &exception);
  return pending ? 1000 + status : status;
}
static double get(napi_env env, napi_value object, napi_value k) {
  napi_value v;
  double n = -1;
  if (done(env, napi_get_property(env, object, k, &v)) == 0) napi_get_value_double(env, v, &n);
  return n;
}
static int names(napi_env env, napi_value object) {
  napi_value list;
  uint32_t n = 0;
  if (done(env, napi_get_property_names(env, object, &list)) == 0) napi_get_array_length(env, list, &n);
  return (int)n;
}
static int filtered(napi_env env, napi_value object, napi_key_filter filter) {
  napi_value list;
  uint32_t n;
  if (napi_get_all_property_names(env, object, napi_key_own_only, filter, napi_key_keep_numbers, &list) != napi_ok ||
      napi_get_array_length(env, list, &n) != napi_ok) return -1;
  return (int)n;
}
static int define(napi_env env, napi_value object, napi_value k, double value, int attributes) {
  napi_property_descriptor d = {NULL, k, NULL, NULL, NULL, num(env, value), attributes, NULL};
  return done(env, napi_define_properties(env, object, 1, &d));
}
static napi_value getter(napi_env env, napi_callback_info info) { return num(env, 7); }
static napi_value setter(napi_env env, napi_callback_info info) {
  say("  the setter ran\n");
  return NULL;
}
static int accessor(napi_env env, napi_value object, napi_value k, int attributes) {
  napi_property_descriptor d = {NULL, k, NULL, getter, setter, NULL, attributes, NULL};
  return done(env, napi_define_properties(env, object, 1, &d));
}
static void change(napi_env env, napi_value object, napi_value k) {
  bool deleted = false;
  int set = done(env, napi_set_property(env, object, k, num(env, 2)));
  double after = get(env, object, k);
  int status = done(env, napi_delete_property(env, object, k, &deleted));
  say(" set %d -> %g, delete %d %d -> %g", set, after, status, deleted, get(env, object, k));
}
static napi_value construct(napi_env env, napi_callback_info info) {
  napi_value self;
  napi_get_cb_info(env, info, NULL, NULL, &self, NULL);
  return self;
}

static napi_value report(napi_env env, napi_callback_info info) {
  napi_value o, x = key(env, u"x", 1);
  used = 0;
  for (int a = 0; a < 8; a++) {
    napi_create_object(env, &o);
    say("attributes %d: define %d", a, define(env, o, x, 1, a));
    say(" names %d", names(env, o));
    change(env, o, x);
    int again = done(env, napi_set_property(env, o, x, num(env, 3)));
    say(", set again %d names %d\n", again, names(env, o));
  }
  for (int a = 0; a < 8; a++) {
    napi_create_object(env, &o);
    define(env, o, x, 1, a);
    say("redefine %d: same %d,", a, define(env, o, x, 1, a));
    say(" value %d", define(env, o, x, 5, a));
    say(" -> %g,", get(env, o, x));
    say(" read-only %d,", define(env, o, x, 5, a & ~napi_writable));
    say(" enumerable flipped %d,", define(env, o, x, 5, a ^ napi_enumerable));
    say(" all %d,", define(env, o, x, 6, 7));
    say(" accessor %d", accessor(env, o, x, napi_configurable));
    say(" -> %g\n", get(env, o, x));
  }
  for (int a = 0; a < 8; a += 2) {
    napi_create_object(env, &o);
    int defined = accessor(env, o, x, a);
    say("accessor %d: define %d names %d\n", a, defined, names(env, o));
    say(" value over it %d", define(env, o, x, 5, 7));
    say(" -> %g names %d,", get(env, o, x), names(env, o));
    bool deleted = false;
    int status = done(env, napi_delete_property(env, o, x, &deleted));
    say(" delete %d %d -> %g\n", status, deleted, get(env, o, x));
  }

  napi_create_object(env, &o);
  napi_set_property(env, o, x, num(env, 1));
  napi_set_named_property(env, o, "y", num(env, 2));
  int replaced = accessor(env, o, x, napi_enumerable | napi_configurable);
  napi_value ordered = NULL;
  int listed = done(env, napi_get_property_names(env, o, &ordered));
  say("getter %d -> %g, order %d", replaced, get(env, o, x), listed);
  for (uint32_t i = 0; listed == 0 && i < 2; i++) {
    napi_value name;
    char buf[8] = {0};
    if (napi_get_element(env, ordered, i, &name) == napi_ok)
      napi_get_value_string_utf8(env, name, buf, sizeof buf, NULL);
    say(" %s", buf);
  }
  bool removed = false;
  napi_delete_property(env, o, x, &removed);
  say(", deleted %d names %d\n", removed, names(env, o));

  napi_create_array(env, &o);
  say("array configurable %d writable %d", filtered(env, o, napi_key_configurable), filtered(env, o, napi_key_writable));
  napi_set_element(env, o, 0, num(env, 1));
  say(", both %d", filtered(env, o, napi_key_enumerable | napi_key_writable));
  napi_object_seal(env, o);
  say(", sealed %d", filtered(env, o, napi_key_configurable));
  napi_object_freeze(env, o);
  say(", frozen %d\n", filtered(env, o, napi_key_writable));

  napi_value ctor, args[1];
  napi_property_descriptor members[] = {
    {"fixed", NULL, NULL, NULL, NULL, num(env, 1), napi_default, NULL},
    {"open", NULL, NULL, NULL, NULL, num(env, 1), napi_writable | napi_enumerable, NULL},
  };
  napi_define_class(env, "C", NAPI_AUTO_LENGTH, construct, NULL, 2, members, &ctor);
  napi_new_instance(env, ctor, 0, args, &o);
  napi_value fixed = key(env, u"fixed", 5), open = key(env, u"open", 4);
  say("inherited:");
  change(env, o, fixed);
  change(env, o, open);
  int override = define(env, o, fixed, 5, 7);
  say("\n own over a read-only one %d -> %g\n", override, get(env, o, fixed));
  say("names before shadow %d", names(env, o));
  int shadow = define(env, o, open, 6, napi_default);
  say(", hidden own %d names %d\n", shadow, names(env, o));

  for (int freeze = 0; freeze < 2; freeze++) {
    napi_create_object(env, &o);
    napi_set_property(env, o, x, num(env, 1));
    say("%s %d:", freeze ? "freeze" : "seal", freeze ? napi_object_freeze(env, o) : napi_object_seal(env, o));
    change(env, o, x);
    bool deleted = false;
    int added = done(env, napi_set_property(env, o, open, num(env, 1)));
    int status = done(env, napi_delete_property(env, o, open, &deleted));
    double after = get(env, o, open);
    int defined = define(env, o, open, 1, 7);
    say(", add %d -> %g, define %d, delete a missing one %d %d\n", added, after, defined, status, deleted);
    if (freeze) {
      int changed = define(env, o, x, 2, napi_enumerable);
      int same = define(env, o, x, 1, napi_enumerable);
      say("frozen redefine changed %d same %d -> %g\n", changed, same, get(env, o, x));
    }
  }

  napi_create_object(env, &o);
  define(env, o, x, NAN, napi_default);
  say("same NaN %d", define(env, o, x, NAN, napi_default));
  define(env, o, open, 0, napi_default);
  say(", opposite zero %d\n", define(env, o, open, -0.0, napi_default));

  napi_value zero = key(env, u"0", 1), one = key(env, u"1", 1), two = key(env, u"2", 1);
  napi_value length = key(env, u"length", 6);
  napi_create_array(env, &o);
  napi_set_element(env, o, 0, num(env, 1));
  napi_object_seal(env, o);
  int shrink = done(env, napi_set_property(env, o, length, num(env, 0)));
  say("sealed shrink %d length %g first %g\n", shrink, get(env, o, length), get(env, o, zero));

  napi_create_array(env, &o);
  define(env, o, zero, 1, napi_default);
  say("hidden index names %d", names(env, o));
  define(env, o, one, 2, napi_configurable);
  accessor(env, o, two, napi_configurable);
  shrink = done(env, napi_set_property(env, o, length, num(env, 0)));
  say(", partial shrink %d length %g", shrink, get(env, o, length));
  napi_set_element(env, o, 1, num(env, 3));
  napi_set_element(env, o, 2, num(env, 4));
  say(", regrown names %d values %g %g\n", names(env, o), get(env, o, one), get(env, o, two));

  napi_create_array(env, &o);
  define(env, o, length, 0, napi_default);
  int grow = done(env, napi_set_element(env, o, 0, num(env, 1)));
  int data = define(env, o, zero, 2, 7);
  say("fixed length set %d define %d length %g\n", grow, data, get(env, o, length));

  // A lone high surrogate, a lone low one, the character both used to become, and the pair the two make.
  char16_t units[] = {0xD800, 0xDC00, 0xFFFD};
  napi_value keys[] = {key(env, units, 1), key(env, units + 1, 1), key(env, units + 2, 1), key(env, units, 2)};
  napi_create_object(env, &o);
  for (int i = 0; i < 4; i++) napi_set_property(env, o, keys[i], num(env, i + 1));
  say("keys: names %d", names(env, o));
  for (int i = 0; i < 4; i++) {
    bool own = false;
    napi_has_own_property(env, o, keys[i], &own);
    say(", %d %g", own, get(env, o, keys[i]));
  }
  napi_value list;
  napi_get_property_names(env, o, &list);
  for (int i = 0; i < 4; i++) {
    napi_value name;
    char16_t got[4] = {0};
    size_t n = 0;
    napi_get_element(env, list, i, &name);
    napi_get_value_string_utf16(env, name, got, 4, &n);
    say(", [%d %x %x]", (int)n, got[0], got[1]);
  }
  bool deleted = false;
  napi_delete_property(env, o, keys[0], &deleted);
  say(", delete %d -> %g %g names %d", deleted, get(env, o, keys[0]), get(env, o, keys[2]), names(env, o));
  define(env, o, keys[0], 8, napi_default);
  define(env, o, keys[2], 9, 7);
  say(", hidden %g %g names %d\n", get(env, o, keys[0]), get(env, o, keys[2]), names(env, o));

  napi_value result;
  napi_create_string_utf8(env, text, used, &result);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value method;
  napi_create_function(env, "report", NAPI_AUTO_LENGTH, report, NULL, &method);
  napi_set_named_property(env, exports, "report", method);
  return exports;
}
