// Promises an addon makes and, with settle = 0, never settles.
#include <node_api.h>
#include <stdio.h>
#include <unistd.h>

static napi_value number(napi_env env, double n) {
  napi_value out;
  napi_create_double(env, n, &out);
  return out;
}
static napi_value promises(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  double count = 0, settle = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  napi_get_value_double(env, argv[0], &count);
  napi_get_value_double(env, argv[1], &settle);
  for (int i = 0; i < count; i++) {
    napi_handle_scope scope;
    napi_deferred deferred;
    napi_value promise;
    napi_open_handle_scope(env, &scope);
    if (napi_create_promise(env, &deferred, &promise) != napi_ok) return number(env, i);
    if (settle) napi_resolve_deferred(env, deferred, number(env, i));
    napi_close_handle_scope(env, scope);
  }
  return number(env, count);
}
// The status of settling one promise a second time.
static napi_value twice(napi_env env, napi_callback_info info) {
  napi_deferred deferred;
  napi_value promise;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok) return number(env, -1);
  if (napi_resolve_deferred(env, deferred, number(env, 1)) != napi_ok) return number(env, -2);
  return number(env, napi_reject_deferred(env, deferred, number(env, 2)));
}
// Resident memory in MiB (Linux).
static napi_value rss(napi_env env, napi_callback_info info) {
  long size = 0, resident = -1;
  FILE* f = fopen("/proc/self/statm", "r");
  if (f) {
    if (fscanf(f, "%ld %ld", &size, &resident) != 2) resident = -1;
    fclose(f);
  }
  return number(env, resident * (double)sysconf(_SC_PAGESIZE) / 1048576);
}

NAPI_MODULE_INIT() {
  napi_value method;
  napi_create_function(env, "promises", NAPI_AUTO_LENGTH, promises, NULL, &method);
  napi_set_named_property(env, exports, "promises", method);
  napi_create_function(env, "twice", NAPI_AUTO_LENGTH, twice, NULL, &method);
  napi_set_named_property(env, exports, "twice", method);
  napi_create_function(env, "rss", NAPI_AUTO_LENGTH, rss, NULL, &method);
  napi_set_named_property(env, exports, "rss", method);
  return exports;
}
