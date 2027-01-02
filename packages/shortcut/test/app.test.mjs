// Unit tests for window-local ("app") shortcuts over lapis/window-runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

// Production modules use NodeNext `.js` relative specifiers for lith / tsc.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("./") && specifier.endsWith(".js") && context.parentURL?.endsWith(".ts")) {
      const tsUrl = new URL(specifier.slice(0, -3) + ".ts", context.parentURL);
      if (existsSync(fileURLToPath(tsUrl))) return { url: tsUrl.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { currentWindowKeys } = await import("@lapisui/core/window-runtime");
const { canonicalKey, matchesAppShortcut, openAppShortcut } = await import("../src/host/app.ts");
const { normalize, parseAccelerator } = await import("../src/host/accel.ts");

function makeEvent(overrides = {}) {
  let defaultPrevented = overrides.defaultPrevented ?? false;
  return {
    type: "keydown",
    key: "k",
    code: "KeyK",
    ctrlKey: true,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    inTextInput: false,
    ...overrides,
    get defaultPrevented() { return defaultPrevented; },
    preventDefault() { defaultPrevented = true; },
  };
}

function press(overrides = {}) {
  const event = makeEvent(overrides);
  currentWindowKeys().dispatch(event);
  return event.defaultPrevented;
}

test("app shortcut enforces exact modifiers, CapsLock-insensitive key matching, repeat, IME, text input, and lease lifecycle", async () => {
  const reg = await openAppShortcut("Ctrl+K");
  assert.equal(reg.accelerator, "Ctrl+K");
  const presses = reg.presses();
  const feed = reg.changes();
  const pending = feed[Symbol.asyncIterator]().next();

  try {
    // Non-matching events: wrong key, extra/missing modifier, keyup, repeat, IME composition, already prevented, text input
    for (const ev of [
      { key: "j" },
      { shiftKey: true },
      { altKey: true },
      { metaKey: true },
      { ctrlKey: false },
      { type: "keyup" },
      { repeat: true },
      { isComposing: true },
      { defaultPrevented: true },
      { inTextInput: true },
    ]) {
      assert.equal(press(ev), ev.defaultPrevented ?? false, JSON.stringify(ev));
    }

    // Exact match + uppercase key (as XKB produces with CapsLock active, shiftKey=false)
    assert.equal(press({ key: "k", ctrlKey: true, shiftKey: false }), true);
    assert.equal(press({ key: "K", ctrlKey: true, shiftKey: false }), true);
    assert.deepEqual(await presses.next(), { done: false, value: undefined });
    assert.deepEqual(await presses.next(), { done: false, value: undefined });

    // Signal ends only its feed and releases without unregistering the shortcut
    const ac = new AbortController();
    const scoped = reg.presses({ signal: ac.signal });
    const waitScoped = scoped.next();
    ac.abort();
    assert.equal((await waitScoped).done, true);
    assert.equal((await reg.presses({ signal: ac.signal }).next()).done, true);
    assert.equal(press({ key: "k", ctrlKey: true }), true);
    assert.deepEqual(await presses.next(), { done: false, value: undefined });

    // Unregister ends presses() and changes() and stops receiving key events
    const nextPress = presses.next();
    await reg[Symbol.asyncDispose]();
    assert.equal((await nextPress).done, true);
    assert.equal((await pending).done, true);
    await reg.close(); // idempotent
    assert.equal(press({ key: "k", ctrlKey: true }), false);
  } finally {
    await reg.close();
  }
});

test("allowInTextInput and key aliases (Space, Esc, Return, Left, F5, +) work as specified", async () => {
  const hits = [];
  const entries = [
    ["space", await openAppShortcut("Ctrl+Space", { allowInTextInput: true })],
    ["esc", await openAppShortcut("Alt+Esc")],
    ["f5", await openAppShortcut("Ctrl+Shift+F5")],
    ["plus", await openAppShortcut("Ctrl++")],
    ["left", await openAppShortcut("Meta+Left")],
    ["enter", await openAppShortcut("Ctrl+Return")],
  ];
  const loops = entries.map(([name, reg]) => (async () => {
    for await (const _ of reg.presses()) hits.push(name);
  })());
  try {
    assert.equal(press({ key: " ", ctrlKey: true, inTextInput: true }), true);
    // Even with allowInTextInput, IME composition must never trigger shortcuts
    assert.equal(press({ key: " ", ctrlKey: true, inTextInput: true, isComposing: true }), false);
    assert.equal(press({ key: "Escape", ctrlKey: false, altKey: true }), true);
    assert.equal(press({ key: "F5", ctrlKey: true, shiftKey: true }), true);
    assert.equal(press({ key: "+", ctrlKey: true }), true);
    assert.equal(press({ key: "ArrowLeft", ctrlKey: false, metaKey: true }), true);
    assert.equal(press({ key: "Enter", ctrlKey: true }), true);
  } finally {
    for (const [, r] of entries) await r.close();
    await Promise.all(loops);
  }
  assert.deepEqual(hits, ["space", "esc", "f5", "plus", "left", "enter"]);
});

test("malformed and unknown app shortcuts are rejected with UNSUPPORTED_OPTION", async () => {
  for (const chord of ["", "Ctrl+", "Ctrl", "Ctrl+Ctrl+K", "Cmd+Meta+K", "Alt+Option+K", "Ctrl+Nonesuch", "Ctrl+K+J"]) {
    await assert.rejects(() => openAppShortcut(chord), { code: "UNSUPPORTED_OPTION" }, chord);
  }
});

test("shared accelerator parser normalizes aliases and rejects duplicate modifiers", () => {
  assert.deepEqual(parseAccelerator("Option+Command+Shift+Control+k"), {
    ctrl: true, alt: true, shift: true, meta: true, key: "k",
  });
  assert.equal(normalize(parseAccelerator("Option+Command+Shift+Control+k")), "Ctrl+Alt+Shift+Meta+K");
  assert.equal(normalize(parseAccelerator("Super+Space")), "Meta+Space");
  assert.equal(normalize(parseAccelerator("Cmd+Space")), "Meta+Space");
  assert.deepEqual(parseAccelerator("Ctrl++"), { ctrl: true, alt: false, shift: false, meta: false, key: "+" });
  assert.equal(normalize(parseAccelerator("Ctrl++")), "Ctrl++");
  assert.deepEqual(parseAccelerator("  alt + ctrl + F12 "), {
    ctrl: true, alt: true, shift: false, meta: false, key: "F12",
  });
  for (const bad of ["", "   ", "Ctrl+", "Ctrl", "Ctrl+Ctrl+K", "Control+Ctrl+K", "Alt+Option+K", "Cmd+Meta+K", "Command+Super+K", "Ctrl+A+B"]) {
    assert.throws(() => parseAccelerator(bad), (e) => e.code === "UNSUPPORTED_OPTION", bad);
  }
});

test("shared matcher (matchesAppShortcut / canonicalKey) headless truth table", () => {
  assert.equal(canonicalKey("Space"), " ");
  assert.equal(canonicalKey("Return"), "enter");
  assert.equal(canonicalKey("Esc"), "escape");
  assert.equal(canonicalKey("Left"), "arrowleft");
  assert.equal(canonicalKey("Right"), "arrowright");
  assert.equal(canonicalKey("Up"), "arrowup");
  assert.equal(canonicalKey("Down"), "arrowdown");
  assert.equal(canonicalKey("K"), "k");

  const ctrlK = parseAccelerator("Ctrl+K");
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true }), ctrlK, false), true);
  assert.equal(matchesAppShortcut(makeEvent({ key: "K", ctrlKey: true, shiftKey: false }), ctrlK, false), true);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, shiftKey: true }), ctrlK, false), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, altKey: true }), ctrlK, false), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, metaKey: true }), ctrlK, false), false);
  assert.equal(matchesAppShortcut(makeEvent({ type: "keyup", key: "k", ctrlKey: true }), ctrlK, false), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, defaultPrevented: true }), ctrlK, true), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, isComposing: true }), ctrlK, true), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, repeat: true }), ctrlK, true), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, inTextInput: true }), ctrlK, false), false);
  assert.equal(matchesAppShortcut(makeEvent({ key: "k", ctrlKey: true, inTextInput: true }), ctrlK, true), true);

  const cmdSpace = parseAccelerator("Command+Space");
  assert.equal(matchesAppShortcut(makeEvent({ key: " ", ctrlKey: false, metaKey: true }), cmdSpace, false), true);
  assert.equal(matchesAppShortcut(makeEvent({ key: "Space", ctrlKey: false, metaKey: true }), cmdSpace, false), true);
  assert.equal(matchesAppShortcut(makeEvent({ key: " ", ctrlKey: true, metaKey: false }), cmdSpace, false), false);

  const plainF5 = parseAccelerator("F5");
  assert.equal(matchesAppShortcut(makeEvent({ key: "F5", ctrlKey: false }), plainF5, false), true);
  assert.equal(matchesAppShortcut(makeEvent({ key: "F5", ctrlKey: true }), plainF5, false), false);

  const allMods = parseAccelerator("Ctrl+Alt+Shift+Meta+Return");
  assert.equal(matchesAppShortcut(makeEvent({ key: "Enter", ctrlKey: true, altKey: true, shiftKey: true, metaKey: true }), allMods, false), true);
  assert.equal(matchesAppShortcut(makeEvent({ key: "Enter", ctrlKey: true, altKey: true, shiftKey: true, metaKey: false }), allMods, false), false);
});
