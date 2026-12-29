// The receiver and the first argument must both be the original wrapped object.
#include <node_api.h>

static int payload;

static napi_value check(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2], self, result;
  void *unwrapped = NULL;
  bool same = false;
  napi_get_cb_info(env, info, &argc, args, &self, NULL);
  if (argc) {
    napi_strict_equals(env, self, args[0], &same);
    napi_unwrap(env, args[0], &unwrapped);
  }
  napi_create_int32(env, (int)argc + 10 * same + 100 * (unwrapped == &payload), &result);
  return result;
}

static napi_value fail(napi_env env, napi_callback_info info) {
  napi_value value;
  napi_create_int32(env, 42, &value);
  napi_throw(env, value);
  return NULL;
}

NAPI_MODULE_INIT() {
  napi_value method;
  napi_wrap(env, exports, &payload, NULL, NULL, NULL);
  napi_create_function(env, "check", NAPI_AUTO_LENGTH, check, NULL, &method);
  napi_set_named_property(env, exports, "check", method);
  napi_create_function(env, "fail", NAPI_AUTO_LENGTH, fail, NULL, &method);
  napi_set_named_property(env, exports, "fail", method);
  napi_set_named_property(env, exports, "self", exports);
  return exports;
}
