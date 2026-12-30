// Contract & #host resolution tests for @lapisui/shortcut across all target conditions.
// Verifies that Linux, Windows, and macOS resolve the shared app host (src/host/app.ts), shared accelerator parser
// (src/host/accel.ts), and @lapisui/core/window-runtime, while other targets resolve their own host without pulling them in.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { assertHost, CAP_TARGETS, listResolvedFiles } from "../../lapis-capability-types/test/support/contracts.mjs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("./") && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts")) {
      const tsUrl = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
      if (existsSync(fileURLToPath(tsUrl))) return { url: tsUrl.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const appHosts = new Set(["linux", "windows", "macos", "ios"]);

describe("@lapisui/shortcut #host resolution across targets", { concurrency: 4 }, () => {
  for (const target of CAP_TARGETS) {
    test("the checker resolves @lapisui/shortcut #host for " + target, async () => {
      const files = await listResolvedFiles(import.meta.dirname, target);
      // every Apple build adds lith-ios or lith-macos: lith-darwin alone has no host of its own
      assertHost(files, "shortcut", target === "darwin" ? "unsupported" : target);
      const hasApp = files.some((f) => f.endsWith("/packages/shortcut/src/host/app.ts"));
      const hasAccel = files.some((f) => f.endsWith("/packages/shortcut/src/host/accel.ts"));
      const hasWindowRuntime = files.some((f) =>
        f.endsWith("/packages/lapis/types/generated/window-runtime.d.ts")
        || f.endsWith("/packages/lapis/src/window-runtime.ts"));

      if (appHosts.has(target)) {
        assert.equal(hasApp, true, `${target} must resolve src/host/app.ts`);
        assert.equal(hasAccel, true, `${target} must resolve shared src/host/accel.ts`);
        assert.equal(hasWindowRuntime, true, `${target} must resolve @lapisui/core/window-runtime`);
      } else {
        assert.equal(hasApp, false, `${target} should not resolve src/host/app.ts`);
      }
      if (target === "windows") {
        assert.ok(files.some((f) => f.endsWith("/packages/shortcut/src/host/windows-accelerator.ts")));
      }
    });
  }
});

test("macOS host routes scope:'app' through @lapisui/core/window-runtime and rejects scope:'global' with NOT_IMPLEMENTED", async () => {
  const { currentWindowKeys } = await import("@lapisui/core/window-runtime");
  const { registerShortcut } = await import("../src/host/macos.ts");

  let hits = 0;
  const regDefault = await registerShortcut("Meta+K", () => { hits++; });
  const regExplicit = await registerShortcut("Cmd+Shift+P", () => { hits += 10; }, { scope: "app" });
  try {
    assert.equal(regDefault.effectiveAccelerator, "Meta+K");
    assert.equal(regExplicit.effectiveAccelerator, "Shift+Meta+P");

    let prevented = false;
    currentWindowKeys().dispatch({
      type: "keydown",
      key: "k",
      code: "KeyK",
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: true,
      repeat: false,
      isComposing: false,
      inTextInput: false,
      get defaultPrevented() { return prevented; },
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.equal(hits, 1);

    prevented = false;
    currentWindowKeys().dispatch({
      type: "keydown",
      key: "P",
      code: "KeyP",
      ctrlKey: false,
      altKey: false,
      shiftKey: true,
      metaKey: true,
      repeat: false,
      isComposing: false,
      inTextInput: false,
      get defaultPrevented() { return prevented; },
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.equal(hits, 11);
  } finally {
    await regDefault.close();
    await regExplicit.close();
  }

  await assert.rejects(() => registerShortcut("Meta+K", () => {}, { scope: "global" }), { code: "NOT_IMPLEMENTED" });
  await assert.rejects(() => registerShortcut("Meta+K", () => {}, { scope: /** @type {any} */ ("bogus") }), { code: "UNSUPPORTED_OPTION" });
});

test("N-07 iOS registers window-local shortcuts and refuses global ones", async () => {
  const { registerShortcut } = await import("../src/host/ios.ts");
  const reg = await registerShortcut("Meta+K", () => {}, { scope: "app" });
  try { assert.equal(reg.effectiveAccelerator, "Meta+K"); } finally { await reg[Symbol.asyncDispose](); }
  assert.equal((await reg.changes().next()).done, true);
  await assert.rejects(registerShortcut("Meta+K", () => {}, { scope: "global" }), { code: "UNSUPPORTED_OPTION" });
});
