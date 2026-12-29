// Loaded only by a per-file Linux supervisor. Even a descendant that calls setsid
// and clears its environment is reparented here when its parent goes away.
#include <errno.h>
#include <node_api.h>
#include <sys/prctl.h>
#include <sys/wait.h>

// Call only after libuv has collected the test leader, with no other spawn pending.
static napi_value reap(napi_env env, napi_callback_info info) {
    pid_t pid;
    do {
        pid = waitpid(-1, NULL, WNOHANG);
    } while (pid > 0 || (pid < 0 && errno == EINTR));
    napi_value empty;
    if ((pid < 0 && errno != ECHILD) || napi_get_boolean(env, pid < 0, &empty) != napi_ok) {
        napi_throw_error(env, NULL, "cannot reap test descendants");
        return NULL;
    }
    return empty;
}

// Peek first so libuv keeps the leader's exit status.
static napi_value reap_orphans(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value arg;
    int32_t leader;
    if (napi_get_cb_info(env, info, &argc, &arg, NULL, NULL) != napi_ok || argc != 1 ||
        napi_get_value_int32(env, arg, &leader) != napi_ok || leader <= 0) {
        napi_throw_type_error(env, NULL, "expected the test leader's pid");
        return NULL;
    }
    for (;;) {
        siginfo_t child;
        child.si_pid = 0;
        if (waitid(P_ALL, 0, &child, WEXITED | WNOHANG | WNOWAIT) == 0) {
            if (child.si_pid == 0 || child.si_pid == leader) return NULL;
            if (waitpid(child.si_pid, NULL, WNOHANG) >= 0) continue;
        }
        if (errno == EINTR) continue;
        if (errno != ECHILD) napi_throw_error(env, NULL, "cannot reap test orphans");
        return NULL;
    }
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor methods[] = {
        { "reap", NULL, reap, NULL, NULL, NULL, napi_default_jsproperty, NULL },
        { "reapOrphans", NULL, reap_orphans, NULL, NULL, NULL, napi_default_jsproperty, NULL },
    };
    if (prctl(PR_SET_CHILD_SUBREAPER, 1UL, 0UL, 0UL, 0UL) != 0 ||
        napi_define_properties(env, exports, 2, methods) != napi_ok) {
        napi_throw_error(env, NULL, "cannot become a test subreaper");
        return NULL;
    }
    return exports;
}
