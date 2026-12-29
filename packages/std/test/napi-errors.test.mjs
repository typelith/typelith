import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
// @requires-archives
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

test("Node-API recognises derived errors before and after the native factory runs", async () => {
  const lith = resolve(import.meta.dirname, "../../..");
  using dir = mkdtempDisposableSync(join(lith, "napi-errors-"));
  const addon = join(dir.path, "errors.node");
  const source = join(dir.path, "errors.c");
  writeFileSync(source, `
    #include <node_api.h>
    static napi_value check(napi_env env, napi_callback_info info) {
      size_t count = 1;
      napi_value value, result;
      bool error;
      if (napi_get_cb_info(env, info, &count, &value, NULL, NULL) != napi_ok ||
          napi_is_error(env, value, &error) != napi_ok ||
          napi_get_boolean(env, error, &result) != napi_ok) {
        napi_throw_error(env, NULL, "error check failed");
        return NULL;
      }
      return result;
    }
    static napi_value range(napi_env env, napi_callback_info info) {
      napi_throw_range_error(env, "E_RANGE", "outside");
      return NULL;
    }
    static napi_value type(napi_env env, napi_callback_info info) {
      napi_throw_type_error(env, "E_TYPE", "invalid");
      return NULL;
    }
    NAPI_MODULE_INIT() {
      napi_property_descriptor methods[] = {
        { .utf8name = "check", .method = check },
        { .utf8name = "range", .method = range },
        { .utf8name = "type", .method = type },
      };
      napi_define_properties(env, exports, 3, methods);
      return exports;
    }
  `);
  execFileSync(process.env.CC ?? "cc", [
    ...(process.platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared"]),
    "-fPIC", "-I", resolve(dirname(process.execPath), "../include/node"), "-o", addon, source,
  ]);
  const project = join(dir.path, "tsconfig.json");
  writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name: "error-test", type: "module" }));
  writeFileSync(project, JSON.stringify({
    extends: join(lith, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] }, files: ["main.ts"],
  }));
  writeFileSync(join(dir.path, "main.ts"), `
    import { dlopen } from "lith:ffi";
    interface Addon { check(value: Error | { name: string }): boolean; range(): void; type(): void }
    const a = dlopen<Addon>(${JSON.stringify(addon)});
    class R extends RangeError {}
    class T extends TypeError {}
    class D extends DOMException {}
    const abort = new D("cancel", "AbortError");
    console.log(a.check(new R()), a.check(new T()), a.check(abort), abort.code, a.check({ name: "Error" }));
    try { a.range(); } catch (e) {
      if (e instanceof RangeError) console.log(a.check(e), e.message, (e as unknown as { code: string }).code);
    }
    try { a.type(); } catch (e) {
      if (e instanceof TypeError) console.log(a.check(e), e.message, (e as unknown as { code: string }).code);
    }
  `);
  const exe = join(dir.path, "main");
  buildProgram(["--project", project, "--dev", "-o", exe, "--jobs", "4"]);
  assert.equal(execFileSync(exe, { encoding: "utf8" }), "true true true 20 false\ntrue outside E_RANGE\ntrue invalid E_TYPE\n");
});
