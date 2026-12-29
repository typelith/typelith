// What real npm addons do that the small addons above do not (napi-rs / node-addon-api packages, 2026-12-24):
// they declare Node-API 10, put static methods on classes, expose writable accessors, write into objects they are given
// and call callbacks with more arguments than the TS signature names.
#define NAPI_VERSION 10
#include <node_api.h>
#include <stdlib.h>

#define CHECK(call) do { if ((call) != napi_ok) { napi_throw_error(env, NULL, #call); return NULL; } } while (0)
#define ARGS(n) size_t argc = n; napi_value argv[n], self; CHECK(napi_get_cb_info(env, info, &argc, argv, &self, NULL))

static napi_value number(napi_env env, double n) { napi_value v; CHECK(napi_create_double(env, n, &v)); return v; }

static void drop(napi_env env, void* data, void* hint) { free(data); }
static napi_value construct(napi_env env, napi_callback_info info) {
  ARGS(1);
  double* count = malloc(sizeof *count);
  CHECK(napi_get_value_double(env, argv[0], count));
  CHECK(napi_wrap(env, self, count, drop, NULL, NULL));
  napi_value label;
  CHECK(napi_create_string_utf8(env, "new", NAPI_AUTO_LENGTH, &label));
  CHECK(napi_set_named_property(env, self, "kept", label));
  return self;
}
static napi_value read_count(napi_env env, napi_callback_info info) {
  ARGS(1);
  double* count;
  CHECK(napi_unwrap(env, self, (void**)&count));
  return number(env, *count);
}
static napi_value get_label(napi_env env, napi_callback_info info) {
  ARGS(1);
  napi_value v;
  CHECK(napi_get_named_property(env, self, "kept", &v));
  return v;
}
static napi_value set_label(napi_env env, napi_callback_info info) {
  ARGS(1);
  CHECK(napi_set_named_property(env, self, "kept", argv[0]));
  return NULL;
}
static napi_value of(napi_env env, napi_callback_info info) {
  ARGS(1);
  napi_value out;
  CHECK(napi_new_instance(env, self, argc, argv, &out));
  return out;
}
static napi_value make(napi_env env, napi_callback_info info) { return number(env, 7); }
// cb(null, 1, 2)
static napi_value each(napi_env env, napi_callback_info info) {
  ARGS(1);
  napi_value args[3], out;
  CHECK(napi_get_null(env, &args[0]));
  args[1] = number(env, 1);
  args[2] = number(env, 2);
  CHECK(napi_call_function(env, self, argv[0], 3, args, &out));
  return out;
}
static napi_value fill(napi_env env, napi_callback_info info) {
  ARGS(1);
  CHECK(napi_set_named_property(env, argv[0], "out", number(env, 5)));
  return NULL;
}
// The Node-API 9 and 10 additions.
static void released(node_api_basic_env env, void* data, void* hint) {}
static napi_value text(napi_env env, napi_callback_info info) {
  static char latin[] = "ext";
  static char16_t wide[] = u"wide";
  napi_value parts[3], joined, key, object;
  bool copied;
  CHECK(node_api_create_external_string_latin1(env, latin, 3, released, NULL, &parts[0], &copied));
  CHECK(node_api_create_external_string_utf16(env, wide, 4, released, NULL, &parts[1], &copied));
  CHECK(node_api_create_property_key_utf16(env, u"key", 3, &key));
  CHECK(napi_create_object(env, &object));
  CHECK(napi_set_property(env, object, key, parts[0]));
  CHECK(node_api_create_property_key_latin1(env, "key", 3, &key));
  CHECK(napi_get_property(env, object, key, &parts[2]));
  CHECK(napi_create_array(env, &joined));
  for (uint32_t i = 0; i < 3; i++) CHECK(napi_set_element(env, joined, i, parts[i]));
  return joined;
}
static napi_value slice(napi_env env, napi_callback_info info) {
  uint8_t* data;
  napi_value buffer, out;
  CHECK(napi_create_arraybuffer(env, 6, (void**)&data, &buffer));
  for (int i = 0; i < 6; i++) data[i] = (uint8_t)i;
  CHECK(node_api_create_buffer_from_arraybuffer(env, buffer, 2, 3, &out));
  return out;
}
static napi_value syntax(napi_env env, napi_callback_info info) {
  node_api_throw_syntax_error(env, "E_SYNTAX", "unexpected");
  return NULL;
}
static napi_value version(napi_env env, napi_callback_info info) {
  uint32_t v;
  CHECK(napi_get_version(env, &v));
  return number(env, v);
}

// A reference to a string (node-addon-api's Persistent): the value while counted, nothing after.
static napi_value held(napi_env env, napi_callback_info info) {
  napi_value text, out, kept, gone;
  napi_ref ref;
  uint32_t count;
  CHECK(napi_create_string_utf8(env, "kept", NAPI_AUTO_LENGTH, &text));
  CHECK(napi_create_reference(env, text, 1, &ref));
  CHECK(napi_get_reference_value(env, ref, &kept));
  CHECK(napi_reference_unref(env, ref, &count));
  CHECK(napi_get_reference_value(env, ref, &gone));
  CHECK(napi_delete_reference(env, ref));
  CHECK(napi_create_array(env, &out));
  CHECK(napi_set_element(env, out, 0, kept));
  if (gone == NULL) CHECK(napi_create_string_utf8(env, "gone", NAPI_AUTO_LENGTH, &gone));
  CHECK(napi_set_element(env, out, 1, gone));
  return out;
}

#define METHOD(name, fn) { name, NULL, fn, NULL, NULL, NULL, napi_default_method, NULL }
NAPI_MODULE_INIT() {
  napi_property_descriptor members[] = {
    METHOD("read", read_count),
    { "label", NULL, NULL, get_label, set_label, NULL, napi_default_jsproperty, NULL },
    { "of", NULL, of, NULL, NULL, NULL, napi_static, NULL },
  };
  napi_value counter, tool, ns, shared;
  CHECK(napi_define_class(env, "Counter", NAPI_AUTO_LENGTH, construct, NULL, 3, members, &counter));
  napi_property_descriptor statics[] = { { "make", NULL, make, NULL, NULL, NULL, napi_static, NULL } };
  CHECK(napi_define_class(env, "Tool", NAPI_AUTO_LENGTH, construct, NULL, 1, statics, &tool));
  CHECK(napi_create_object(env, &ns));
  CHECK(napi_set_named_property(env, ns, "Tool", tool));
  CHECK(napi_create_object(env, &shared));
  CHECK(napi_set_named_property(env, shared, "x", number(env, 1)));
  CHECK(napi_set_named_property(env, shared, "y", number(env, 2)));
  napi_property_descriptor functions[] = {
    METHOD("each", each), METHOD("fill", fill), METHOD("text", text), METHOD("slice", slice),
    METHOD("syntax", syntax), METHOD("version", version), METHOD("held", held),
  };
  CHECK(napi_define_properties(env, exports, 7, functions));
  CHECK(napi_set_named_property(env, exports, "Counter", counter));
  CHECK(napi_set_named_property(env, exports, "ns", ns));
  CHECK(napi_set_named_property(env, exports, "shared", shared));
  return exports;
}
