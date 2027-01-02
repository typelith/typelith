import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { emitExports } from "../src/bindgen/clang/c.ts";
// @requires-archives
import { runLith } from "./support/lith.mjs";

test("Clang header → package module → native calls, globals and one CF release", async (t) => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-c-"));
  const dir = tmp.path;
  const messages = [];
  const lith = async (args) => {
    const { code, output } = await runLith(args);
    messages.push(output);
    return code;
  };
  const header = join(dir, "sample.h"), lib = join(dir, "sample.so");
  const os = process.platform === "darwin" ? "macos" : "linux";
  writeFileSync(header, `typedef const void * Ref;
      extern unsigned long count(const char *);
      extern int releases;
      extern char echo(char);
      extern int alias(void) __asm__("${os === "macos" ? "_real" : "real"}");
      extern int class(void);
      extern Ref acquire(int) __attribute__((cf_returns_retained));
      extern void unused(void);
      extern int bad(int, ...);`);
  writeFileSync(join(dir, "sample.c"), `#include "sample.h"
      int releases;
      char echo(char c) { return c; }
      int alias(void) { return 42; }
      int class(void) { return 1; }
      unsigned long count(const char *p) { unsigned long n=0; while (*p++) ++n; return n; }
      Ref acquire(int ok) { return ok ? &releases : 0; }
      void CFRelease(Ref p) { if (p == &releases) ++releases; }`);
  execFileSync("clang", ["-funsigned-char", "-shared", "-fPIC", join(dir, "sample.c"), "-o", lib]);
  const args = ["bindgen", "c", header, "--platform", os, "--library", lib, "-o", dir, "--roots"];
  assert.equal(await lith([...args, "bad"]), 1);
  assert.match(messages.join(""), /fixed C prototype/);
  assert.equal(await lith([...args, "count,releases,acquire,echo,alias,class", "--", "-funsigned-char"]), 0, messages.join(""));
  const file = "src/gen/" + os + ".gen.ts";
  const code = readFileSync(join(dir, file), "utf8");
  assert.doesNotMatch(code, /unused/);
  await t.test("B-02", () => assert.match(code, /getSymbol\("echo"\).*"arguments":\["uint8"\],"return":"uint8"/));
  await t.test("B-09", () => {
    assert.match(code, /getSymbol\("real"\)/);
    assert.match(code, /getSymbol\("count"\)/);
  });
  await t.test("B-10", () => {
    // default is a C keyword too, so exercise it at the shared DLL/C emitter.
    const dll = emitExports([{ name: "default", entry: "default", args: [], result: "int32", library: lib }]);
    assert.deepEqual([code.includes("export const class_ ="), dll.includes("export const default_ =")], [true, true]);
  });
  await t.test("a bool datum and a bool parameter are booleans", () => {
    const text = emitExports([{ name: "flag", entry: "flag", result: "bool", library: lib },
      { name: "make", entry: "make", args: ["bool"], result: "pointer", retained: true, library: lib }]);
    assert.match(text, /getUint8\(0\) !== 0/);
    assert.match(text, /function make\(a0: boolean\)/);
  });
  assert.equal(code.split(JSON.stringify(lib)).length, 2, "the library is named only at its constructor");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "c-probe", type: "module" }));
  writeFileSync(join(dir, "main.ts"), `import { count, releases, acquire, echo, alias, class_ } from "./src/gen/${os}.gen.js";
      console.log(echo(255) === 255, alias(), class_());
      console.log(count("hello"), releases(), acquire(0) === null);
      const ref = acquire(1);
      if (ref) { await ref.close(); await ref.close(); }
      console.log(releases());`);
  const project = join(dir, "tsconfig.json"), exe = join(dir, "probe");
  writeFileSync(project, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] }, files: ["main.ts"],
  }));
  for (const mode of ["--dev", "--release"]) {
    assert.equal(await lith(["build", mode, "--requirements", join(dir, "needs.json"), "--project", project, "-o", exe, "--jobs", "4"]), 0, messages.join(""));
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "needs.json"))), { libraries: [lib] });
    assert.equal(execFileSync(exe, { encoding: "utf8" }), "true 42 1\n5n 0 true\n1\n");
  }
});

test("lith bindgen c reads the header for --platform, not for the machine it runs on (BE-7.7)", async (t) => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-c-target-"));
  const dir = tmp.path;
  let messages = "";
  const lith = async (args) => {
    const { code, output } = await runLith(args);
    messages += output;
    return code;
  };
  const header = join(dir, "sample.h");
  writeFileSync(header, `extern unsigned long count(void);
      extern __SIZE_TYPE__ size(void);
      #if defined(_WIN32)
      extern int on_windows(void);
      #elif defined(__ANDROID__)
      extern int on_android(void);
      #elif defined(__linux__)
      extern int on_linux(void);
      #elif defined(__ENVIRONMENT_IPHONE_OS_VERSION_MIN_REQUIRED__)
      extern int on_ios(void);
      #elif defined(__APPLE__)
      extern int on_macos(void);
      #endif
      #ifdef __aarch64__
      extern int on_arm64(void);
      #endif
    `);
  const own = process.platform === "darwin" ? "macos" : "linux";
  const run = (platform, roots, ...clang) => {
    messages = "";
    return lith(["bindgen", "c", header, "--library", "sample", "--platform", platform, "--roots", roots, "-o", join(dir, platform), ...clang]);
  };
  const results = (platform) => Object.fromEntries([...readFileSync(join(dir, platform, `src/gen/${platform}.gen.ts`), "utf8")
    .matchAll(/getSymbol\("(\w+)"\).*"return":"(\w+)"/g)].map((m) => [m[1], m[2]]));
  const platforms = ["ios", "macos", "android", "linux", "windows"];
  for (const platform of platforms) await t.test(platform, async () => {
    assert.equal(await run(platform, `count,size,on_${platform}`), 0, messages);
    assert.deepEqual(results(platform), { count: platform === "windows" ? "uint32" : "uint64", size: "uint64", [`on_${platform}`]: "int32" });
  });
  await t.test("the user's own target of the platform is used", async () => {
    for (const target of [["--target=aarch64-pc-windows-msvc"], ["-target", "aarch64-pc-windows-msvc"]])
      assert.equal(await run("windows", "count,on_windows,on_arm64", "--", ...target), 0, messages);
    assert.equal(await run("windows", "on_arm64"), 1, "the default is x86_64");
  });
  await t.test("the user's own target of another platform is refused", async () => {
    const other = own === "macos" ? "linux" : "macos";
    for (const [platform, target] of [[own, "x86_64-pc-windows-msvc"], ["windows", "x86_64-unknown-linux-gnu"], [other, "x86_64-pc-windows-msvc"]]) {
      assert.equal(await run(platform, "count", "--", `--target=${target}`), 2, messages);
      assert.ok(messages.includes(`clang targets ${target}, not --platform ${platform}`), messages);
      // the suggestion works as it is printed
      const suggested = /for example: (-- --target=\S+)/.exec(messages)[1].split(" ");
      assert.equal(await run(platform, `count,on_${platform}`, ...suggested), 0, messages);
    }
  });
  await t.test("a system header of the platform that is not here is Clang's error, never this machine's header", async () => {
    writeFileSync(header, "#include <stdio.h>\nextern int count(void);\n");
    for (const platform of platforms.filter((p) => p !== own)) {
      assert.equal(await run(platform, "count"), 1, platform);
      assert.match(messages, /sample\.h:1:10: fatal error: 'stdio\.h' file not found/, platform);
    }
    assert.equal(await run(own, "count"), 0, messages);
    // Clang's own headers follow the target
    writeFileSync(header, "#include <stddef.h>\n#include <stdint.h>\nextern size_t count(int64_t, wchar_t);\n");
    for (const platform of platforms) {
      assert.equal(await run(platform, "count"), 0, messages);
      assert.deepEqual(results(platform), { count: "uint64" });
    }
  });
});

test("lith bindgen c refuses what a call through the target's default C ABI would get wrong", async (t) => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "bindgen-c-abi-"));
  const dir = tmp.path;
  let messages = "";
  const lith = async (args) => {
    const { code, output } = await runLith(args);
    messages += output;
    return code;
  };
  const header = join(dir, "sample.h");
  writeFileSync(header, `extern unsigned long n; extern void *p;
      int plain(int);
      void leaves(int) __attribute__((noreturn));
      #ifdef __x86_64__
      int __attribute__((ms_abi)) microsoft(int);
      int __attribute__((sysv_abi)) unix_like(int);
      typedef int __attribute__((ms_abi)) Callee(int);
      extern Callee named;
      int __attribute__((preserve_most)) kept(int);
      #endif`);
  const run = (platform, target, roots, out = platform) => {
    messages = "";
    return lith(["bindgen", "c", header, "--library", "sample", "--platform", platform, "--roots", roots, "-o", join(dir, out), "--", `--target=${target}`]);
  };
  const linux = "x86_64-unknown-linux-gnu", windows = "x86_64-pc-windows-msvc";
  await t.test("an explicit calling convention other than the default", async () => {
    for (const [platform, target, name] of [["linux", linux, "microsoft"], ["linux", linux, "kept"], ["windows", windows, "unix_like"]]) {
      assert.equal(await run(platform, target, name, "refused"), 1, name);
      assert.match(messages, /may change how it is called/);
    }
    assert.equal(await run("linux", linux, "named", "refused"), 1);
    assert.equal(await run("linux", linux, "plain,leaves,unix_like"), 0, messages);
    assert.equal(await run("windows", windows, "plain,leaves,microsoft"), 0, messages);
  });
  await t.test("a target with other pointers, another `long` or another byte order", async () => {
    for (const target of ["i686-unknown-linux-gnu", "x86_64-unknown-linux-gnux32", "aarch64_be-unknown-linux-gnu"]) {
      assert.equal(await run("linux", target, "n,p", "refused"), 2, target);
      assert.match(messages, /not a 64-bit little-endian target of linux/);
    }
    assert.equal(await run("windows", "i686-pc-windows-msvc", "n,p", "refused"), 2);
    for (const [platform, target] of [["linux", linux], ["windows", windows]]) assert.equal(await run(platform, target, "n,p"), 0, messages);
  });
  assert.equal(existsSync(join(dir, "refused")), false);
});
