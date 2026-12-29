// Test addon for the Node-API runtime, compiled by crates/lith-runtime/tests/napi.rs against Node's own
// headers in one of five registration variants:
//   -DADDON_MODERN   NAPI_MODULE from node_api.h (exported napi_register_module_v1 + version hook), NAPI_VERSION 6
//   -DADDON_LEGACY   the old constructor protocol: napi_module_register with nm_version 1
//   -DADDON_BADVER   the constructor protocol with a V8 ABI number (nm_version 127)
//   -DADDON_FUTURE   exported init asking for Node-API 11
//   -DADDON_EXPERIMENTAL  exported init asking for NAPI_VERSION_EXPERIMENTAL
//   -DADDON_NONE     no registration at all
#if defined(ADDON_MODERN)
#define NAPI_VERSION 6
#else
#define NAPI_VERSION 8
#endif
#include <node_api.h>
// Node-API 9 in Node's headers, but part of lith's v8 table.
NAPI_EXTERN napi_status NAPI_CDECL node_api_get_module_file_name(napi_env env, const char** result);
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define CHECK(call)                                                                                      \
  do {                                                                                                   \
    if ((call) != napi_ok) {                                                                             \
      napi_throw_error(env, "CHECK", #call);                                                             \
      return NULL;                                                                                       \
    }                                                                                                    \
  } while (0)

static char log_path[4096];
static char log_name[64];
static void log_line(const char* text) {
  if (!log_path[0]) return;
  FILE* f = fopen(log_path, "a");
  if (!f) return;
  fprintf(f, "%s:%s\n", log_name, text);
  fclose(f);
}

static double number_arg(napi_env env, napi_callback_info info, int index) {
  size_t argc = 4;
  napi_value argv[4];
  double out = 0;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if ((size_t)index < argc) napi_get_value_double(env, argv[index], &out);
  return out;
}
static napi_value number(napi_env env, double n) {
  napi_value out;
  napi_create_double(env, n, &out);
  return out;
}

// ── wraps under GC pressure: each finalizer calls back into Node-API (re-entrancy) ──
static int wrapped_finalized;
typedef struct {
  napi_ref self;
  int id;
} Wrapped;
static void wrapped_finalize(napi_env env, void* data, void* hint) {
  Wrapped* w = data;
  napi_value scratch;
  // A finalizer may allocate and delete references (Node-API calls from inside the safe point).
  napi_create_object(env, &scratch);
  napi_delete_reference(env, w->self);
  free(w);
  wrapped_finalized++;
}
static napi_value wrap_many(napi_env env, napi_callback_info info) {
  int n = (int)number_arg(env, info, 0);
  for (int i = 0; i < n; i++) {
    napi_handle_scope scope;
    CHECK(napi_open_handle_scope(env, &scope));
    napi_value object;
    CHECK(napi_create_object(env, &object));
    Wrapped* w = malloc(sizeof(Wrapped));
    w->id = i;
    CHECK(napi_wrap(env, object, w, wrapped_finalize, NULL, &w->self));
    void* back = NULL;
    CHECK(napi_unwrap(env, object, &back));
    if (back != w) {
      napi_throw_error(env, NULL, "unwrap mismatch");
      return NULL;
    }
    CHECK(napi_close_handle_scope(env, scope));
  }
  return NULL;
}
static napi_value wrapped(napi_env env, napi_callback_info info) {
  return number(env, wrapped_finalized);
}

// ── per-environment instance data ──
static void instance_finalize(napi_env env, void* data, void* hint) {
  char line[64];
  snprintf(line, sizeof line, "instance:%d", *(int*)data);
  log_line(line);
  free(data);
}
static napi_value set_instance(napi_env env, napi_callback_info info) {
  int* data = malloc(sizeof(int));
  *data = (int)number_arg(env, info, 0);
  CHECK(napi_set_instance_data(env, data, instance_finalize, NULL));
  return NULL;
}
static napi_value get_instance(napi_env env, napi_callback_info info) {
  int* data = NULL;
  CHECK(napi_get_instance_data(env, (void**)&data));
  return number(env, data ? *data : -1);
}

// ── exit order: cleanup hooks (LIFO), async cleanup hooks, finalizers, instance data ──
static void cleanup(void* arg) {
  char line[64];
  snprintf(line, sizeof line, "cleanup:%s", (const char*)arg);
  log_line(line);
}
#if NAPI_VERSION >= 8
static void* finish_cleanup(void* handle) {
  const char* ms = getenv("LITH_TEST_CLEANUP_MS");
  usleep(ms ? atoi(ms) * 1000 : 200000);
  log_line("async-done");
  napi_remove_async_cleanup_hook(handle);
  return NULL;
}
// "2" is done on another thread, after the hook has returned.
static void async_cleanup(napi_async_cleanup_hook_handle handle, void* arg) {
  char line[64];
  snprintf(line, sizeof line, "async:%s", (const char*)arg);
  log_line(line);
  pthread_t thread;
  if (strcmp(arg, "2") || pthread_create(&thread, NULL, finish_cleanup, handle)) napi_remove_async_cleanup_hook(handle);
  else pthread_detach(thread);
}
#endif
// setLog(path, name): appends "name:event" lines to path from now on, and registers the exit hooks.
static napi_value set_log(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  size_t length;
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  CHECK(napi_get_value_string_utf8(env, argv[0], log_path, sizeof log_path, &length));
  CHECK(napi_get_value_string_utf8(env, argv[1], log_name, sizeof log_name, &length));
  CHECK(napi_add_env_cleanup_hook(env, cleanup, "A"));
  CHECK(napi_add_env_cleanup_hook(env, cleanup, "B"));
  CHECK(napi_add_env_cleanup_hook(env, cleanup, "gone"));
  CHECK(napi_remove_env_cleanup_hook(env, cleanup, "gone"));
  CHECK(napi_add_env_cleanup_hook(env, cleanup, "C"));
#if NAPI_VERSION >= 8  // async cleanup hooks are Node-API 8
  CHECK(napi_add_async_cleanup_hook(env, async_cleanup, "1", NULL));
  CHECK(napi_add_async_cleanup_hook(env, async_cleanup, "2", NULL));
  napi_async_cleanup_hook_handle gone;
  CHECK(napi_add_async_cleanup_hook(env, async_cleanup, "gone", &gone));
  CHECK(napi_remove_async_cleanup_hook(gone));
#endif
  return NULL;
}

// ── async work ──
typedef struct {
  napi_async_work work;
  napi_ref callback;
  double input;
  double output;
} Job;
static napi_status last_status = -1;
static void job_execute(napi_env env, void* data) {
  Job* job = data;
  double sum = 0;
  for (int i = 1; i <= (int)job->input; i++) sum += i;
  job->output = sum;
}
static void job_complete(napi_env env, napi_status status, void* data) {
  Job* job = data;
  last_status = status;
  napi_value callback, global, result = number(env, status == napi_ok ? job->output : -1);
  napi_get_reference_value(env, job->callback, &callback);
  napi_get_global(env, &global);
  napi_call_function(env, global, callback, 1, &result, NULL);
  napi_delete_reference(env, job->callback);
  napi_delete_async_work(env, job->work);
  free(job);
}
// startWork(n, callback, cancel)
static napi_value start_work(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3], name;
  bool cancel = false;
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  Job* job = calloc(1, sizeof(Job));
  CHECK(napi_get_value_double(env, argv[0], &job->input));
  CHECK(napi_create_reference(env, argv[1], 1, &job->callback));
  if (argc > 2) napi_get_value_bool(env, argv[2], &cancel);
  CHECK(napi_create_string_utf8(env, "job", NAPI_AUTO_LENGTH, &name));
  CHECK(napi_create_async_work(env, NULL, name, job_execute, job_complete, job, &job->work));
  CHECK(napi_queue_async_work(env, job->work));
  if (cancel) napi_cancel_async_work(env, job->work);
  return NULL;
}
static napi_value work_status(napi_env env, napi_callback_info info) {
  return number(env, last_status);
}

// ── thread-safe functions ──
typedef struct {
  napi_threadsafe_function tsfn;
  int count;
} Feed;
static void tsfn_call_js(napi_env env, napi_value js_cb, void* context, void* data) {
  int value = (int)(size_t)data;
  if (env == NULL) {
    char line[64];
    snprintf(line, sizeof line, "tsfn-drop:%d", value);
    log_line(line);
    return;
  }
  napi_value arg = number(env, value), global;
  napi_get_global(env, &global);
  napi_call_function(env, global, js_cb, 1, &arg, NULL);
}
static void tsfn_finalize(napi_env env, void* data, void* hint) {
  log_line("tsfn-finalize");
  free(data);
}
static void* feed_thread(void* arg) {
  Feed* feed = arg;
  for (int i = 1; i <= feed->count; i++) napi_call_threadsafe_function(feed->tsfn, (void*)(size_t)i, napi_tsfn_blocking);
  napi_release_threadsafe_function(feed->tsfn, napi_tsfn_release);
  return NULL;
}
// tsfnFeed(callback, count, hold): `count` items from another thread; with `hold`, the items stay queued (the
// function is unref'd and nobody pumps) and the environment's exit hands them to call_js_cb(NULL, ...).
static napi_value tsfn_feed(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3], name;
  bool hold = false;
  CHECK(napi_get_cb_info(env, info, &argc, argv, NULL, NULL));
  Feed* feed = calloc(1, sizeof(Feed));
  double count;
  CHECK(napi_get_value_double(env, argv[1], &count));
  feed->count = (int)count;
  if (argc > 2) napi_get_value_bool(env, argv[2], &hold);
  CHECK(napi_create_string_utf8(env, "feed", NAPI_AUTO_LENGTH, &name));
  CHECK(napi_create_threadsafe_function(env, argv[0], NULL, name, 0, 1, feed, tsfn_finalize, NULL, tsfn_call_js, &feed->tsfn));
  if (hold) {
    CHECK(napi_unref_threadsafe_function(env, feed->tsfn));
    for (int i = 1; i <= feed->count; i++) CHECK(napi_call_threadsafe_function(feed->tsfn, (void*)(size_t)i, napi_tsfn_nonblocking));
    return NULL;
  }
  pthread_t thread;
  pthread_create(&thread, NULL, feed_thread, feed);
  pthread_detach(thread);
  return NULL;
}

// ── what Node-API leaves to std: Date, DataView, ToString / ToNumber, detached views ──
#if NAPI_VERSION < 7  // the MODERN variant asks for 6; detaching is Node-API 7
napi_status napi_detach_arraybuffer(napi_env env, napi_value arraybuffer);
#endif
static napi_value conversions(napi_env env, napi_callback_info info) {
  char report[512];
  size_t at = 0;
#define ADD(...) at += (size_t)snprintf(report + at, sizeof report - at, __VA_ARGS__)
  napi_value date, buffer, view, back, array, object, text, out;
  double time = 0, parsed = 0;
  bool is = false;
  void *bytes, *data = NULL;
  size_t length = 9, offset = 9;
  char utf8[64];
  CHECK(napi_create_date(env, 1234, &date));
  CHECK(napi_get_date_value(env, date, &time));
  CHECK(napi_is_date(env, date, &is));
  ADD("date %d %.0f;", is, time);
  CHECK(napi_create_arraybuffer(env, 8, &bytes, &buffer));
  CHECK(napi_create_dataview(env, 4, buffer, 2, &view));
  CHECK(napi_get_dataview_info(env, view, &length, &data, &back, &offset));
  ADD("view %zu %zu %d;", length, offset, data == (char*)bytes + 2);
  CHECK(napi_get_buffer_info(env, view, &data, &length));
  ADD("viewBuffer %zu %d;", length, data == (char*)bytes + 2);
  CHECK(napi_create_typedarray(env, napi_uint8_array, 4, buffer, 2, &array));
  CHECK(napi_detach_arraybuffer(env, buffer));
  CHECK(napi_get_buffer_info(env, array, &data, &length));
  ADD("detached %zu %d;", length, data == NULL);
  CHECK(napi_get_buffer_info(env, view, &data, &length));
  ADD("detachedView %zu %d;", length, data == NULL);
  CHECK(napi_create_array_with_length(env, 2, &array));
  CHECK(napi_set_element(env, array, 0, number(env, 1)));
  CHECK(napi_set_element(env, array, 1, number(env, 2)));
  CHECK(napi_coerce_to_string(env, array, &text));
  CHECK(napi_get_value_string_utf8(env, text, utf8, sizeof utf8, NULL));
  ADD("string %s;", utf8);
  CHECK(napi_create_object(env, &object));
  CHECK(napi_coerce_to_string(env, object, &text));
  CHECK(napi_get_value_string_utf8(env, text, utf8, sizeof utf8, NULL));
  ADD("%s;", utf8);
  CHECK(napi_coerce_to_number(env, date, &out));
  CHECK(napi_get_value_double(env, out, &parsed));
  ADD("number %.0f", parsed);
#undef ADD
  CHECK(napi_create_string_utf8(env, report, NAPI_AUTO_LENGTH, &out));
  return out;
}
// an exception thrown where no JavaScript can catch it
static void throw_execute(napi_env env, void* data) {}
static void throw_complete(napi_env env, napi_status status, void* data) {
  napi_throw_error(env, NULL, "from complete");
}
static napi_value throw_later(napi_env env, napi_callback_info info) {
  napi_value name;
  napi_async_work work;
  CHECK(napi_create_string_utf8(env, "throws", NAPI_AUTO_LENGTH, &name));
  CHECK(napi_create_async_work(env, NULL, name, throw_execute, throw_complete, NULL, &work));
  CHECK(napi_queue_async_work(env, work));
  return NULL;
}

// ── errors, version, file name ──
static napi_value fail(napi_env env, napi_callback_info info) {
  napi_throw_type_error(env, "E_TEST", "bad input");
  return NULL;
}
static napi_value version(napi_env env, napi_callback_info info) {
  uint32_t v;
  CHECK(napi_get_version(env, &v));
  return number(env, v);
}
static napi_value file_name(napi_env env, napi_callback_info info) {
  const char* name;
  napi_value out;
  CHECK(node_api_get_module_file_name(env, &name));
  CHECK(napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &out));
  return out;
}

__attribute__((unused)) static napi_value init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"wrapMany", NULL, wrap_many, NULL, NULL, NULL, napi_default, NULL},
      {"wrapped", NULL, wrapped, NULL, NULL, NULL, napi_default, NULL},
      {"setInstance", NULL, set_instance, NULL, NULL, NULL, napi_default, NULL},
      {"getInstance", NULL, get_instance, NULL, NULL, NULL, napi_default, NULL},
      {"setLog", NULL, set_log, NULL, NULL, NULL, napi_default, NULL},
      {"startWork", NULL, start_work, NULL, NULL, NULL, napi_default, NULL},
      {"workStatus", NULL, work_status, NULL, NULL, NULL, napi_default, NULL},
      {"tsfnFeed", NULL, tsfn_feed, NULL, NULL, NULL, napi_default, NULL},
      {"fail", NULL, fail, NULL, NULL, NULL, napi_default, NULL},
      {"version", NULL, version, NULL, NULL, NULL, napi_default, NULL},
      {"fileName", NULL, file_name, NULL, NULL, NULL, napi_default, NULL},
      {"conversions", NULL, conversions, NULL, NULL, NULL, napi_default, NULL},
      {"throwLater", NULL, throw_later, NULL, NULL, NULL, napi_default, NULL},
  };
  if (napi_define_properties(env, exports, sizeof props / sizeof props[0], props) != napi_ok) return NULL;
  return exports;
}

#if defined(ADDON_MODERN)
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
#elif defined(ADDON_LEGACY) || defined(ADDON_BADVER)
// What NAPI_MODULE expanded to before Node-API 9 added the exported initializer.
static napi_module module = {
#if defined(ADDON_LEGACY)
    NAPI_MODULE_VERSION,
#else
    127,
#endif
    0, __FILE__, init, "addon", NULL, {0},
};
__attribute__((constructor)) static void register_module(void) { napi_module_register(&module); }
#elif defined(ADDON_EXPERIMENTAL)
NAPI_MODULE_EXPORT int32_t node_api_module_get_api_version_v1(void) { return 2147483647; }
NAPI_MODULE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) { return init(env, exports); }
#elif defined(ADDON_FUTURE)
NAPI_MODULE_EXPORT int32_t node_api_module_get_api_version_v1(void) { return 11; }
NAPI_MODULE_EXPORT napi_value napi_register_module_v1(napi_env env, napi_value exports) { return init(env, exports); }
#endif
