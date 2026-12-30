// @lapisui/clipboard on Linux: a Lapis program built with `lith build` (dev and
// release) uses the session's real clipboard through the Lapis host (crates/lapis-host `clipboard`); the same clipboard is read and
// written from outside by independent tools as ground truth: xclip on a private Xvfb (X11 CLIPBOARD, INCR both ways) and
// wl-copy / wl-paste on sway headless (Wayland ext-data-control). Private bus-less sessions: Xvfb / sway run with private XDG
// directories. A missing tool is reported NOT RUN with what to install, never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { registerHooks } from "node:module";
import { createInterface } from "node:readline";

import { Session, build, find, missing, until } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const XVFB = find("Xvfb");
const XCLIP = find("xclip");
const SWAY = find("sway");
const WL_COPY = find("wl-copy");
const WL_PASTE = find("wl-paste");
const x11Skip = missing([["Xvfb", XVFB, "put it on PATH"], ["xclip", XCLIP, "put it on PATH"]]);
const waylandSkip = missing([["sway", SWAY, "a wlroots compositor with ext-data-control on PATH"], ["wl-copy", WL_COPY, "wl-clipboard on PATH"], ["wl-paste", WL_PASTE, "wl-clipboard on PATH"]]);

test("user text goes to the UTF-8 selection well-formed", async () => {
  const runtime = "data:text/javascript," + encodeURIComponent(`
    export const written = [];
    export const clipboardBackend = () => "x11", clipboardWrite = (items) => written.push(items);
    export const clipboardClear = 0, clipboardHas = 0, clipboardRead = 0, CLIPBOARD_HTML = 1, CLIPBOARD_PNG = 2, CLIPBOARD_TEXT = 3, CLIPBOARD_URL = 4;`);
  const hook = registerHooks({ resolve: (s, c, next) => s === "@lapisui/core/clipboard-runtime" ? { url: runtime, shortCircuit: true } : next(s, c) });
  try {
    const { writeText } = await import("../src/host/linux.ts");
    await writeText("a\ud800");
    assert.equal((await import(runtime)).written[0].text, "a\ufffd");
  } finally { hook.deregister(); }
});

const pattern = (n) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31) % 251));
const sum = (b) => { let h = 0; for (const x of b) h = (h * 31 + x) >>> 0; return `${b.length}:${h}`; };

/** The program as a line protocol: `ask(cmd)` writes a line and resolves with the next answer line. */
function drive(exe, env) {
  const child = spawn(exe, [], { env, stdio: ["pipe", "pipe", "inherit"] });
  const lines = [];
  const waiting = [];
  const rl = createInterface({ input: child.stdout });
  rl.on("line", (l) => { const w = waiting.shift(); if (w) w.resolve(l); else lines.push(l); });
  child.once("exit", (code, sig) => {
    for (const w of waiting.splice(0)) w.reject(new Error(`the program exited early (${code ?? sig})`));
  });
  const next = () => new Promise((res, rej) => {
    const l = lines.shift();
    if (l !== undefined) return res(l);
    if (child.exitCode !== null || child.signalCode !== null) return rej(new Error("the program already exited"));
    const t = setTimeout(() => {
      const i = waiting.indexOf(entry);
      if (i >= 0) waiting.splice(i, 1);
      rej(new Error("the program did not answer"));
    }, 30000);
    t.unref();
    const entry = {
      resolve: (x) => { clearTimeout(t); res(x); },
      reject: (e) => { clearTimeout(t); rej(e); },
    };
    waiting.push(entry);
  });
  const close = async () => {
    rl.close();
    for (const w of waiting.splice(0)) w.reject(new Error("driver closed"));
    if (child.exitCode === null && child.signalCode === null) {
      const done = new Promise((r) => child.once("exit", r));
      try { child.kill("SIGTERM"); } catch {}
      let t;
      await Promise.race([
        done,
        new Promise((r) => {
          t = setTimeout(() => {
            if (child.exitCode === null && child.signalCode === null) {
              try { child.kill("SIGKILL"); } catch {}
            }
            r();
          }, 2000);
          t.unref();
        }),
      ]);
      clearTimeout(t);
    }
    child.stdin.destroy();
    child.stdout.destroy();
  };
  return {
    child, ready: next,
    ask: async (cmd) => { child.stdin.write(cmd + "\n"); return next(); },
    quit: async () => {
      if (child.exitCode === null && child.signalCode === null) {
        const done = new Promise((r) => child.once("exit", r));
        child.stdin.write("quit\n");
        child.stdin.end();
        let t;
        await Promise.race([
          done,
          new Promise((r) => { t = setTimeout(r, 5000); t.unref(); }),
        ]);
        clearTimeout(t);
      }
      await close();
    },
    close,
  };
}

for (const mode of ["dev", "release"]) {
  test(`a Lapis program uses the real X11 clipboard, xclip is the ground truth (${mode})`, { skip: x11Skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    let p;
    try {
      copyFileSync(join(PKG, "test/linux/clipboard-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "clipboard");
      const display = await session.startXvfb(XVFB);
      const env = { ...session.env, LITH_CLIPBOARD: "x11" };
      const xclip = (...a) => session.run(XCLIP, ["-selection", "clipboard", ...a]).stdout;
      const xclipSet = async (type, data) => {
        const c = spawn(XCLIP, ["-selection", "clipboard", "-t", type, "-i"], {
          env: session.env,
          stdio: ["pipe", "ignore", "ignore"],
          detached: process.platform !== "win32",
        });
        session.children.push(c);
        const done = new Promise((r) => c.once("exit", r));
        c.stdin.end(data);
        await done;
        const owned = Buffer.from(data);
        await until(`xclip to own ${type}`, () => owned.equals(spawnSync(XCLIP, ["-selection", "clipboard", "-o", "-t", type], { env: session.env, maxBuffer: 1 << 26 }).stdout));
      };

      p = drive(exe, env);
      assert.equal(await p.ready(), "ready");
      assert.equal(await p.ask("has text"), "ok false", `nothing owns the selection on ${display}`);
      assert.equal(await p.ask("read-text"), 'ok ""');
      assert.equal(await p.ask("read-html"), "ok null");

      assert.equal(await p.ask("write-text héllo ☃ 1"), 'ok {"sensitive":false,"localOnly":false,"expiresInMs":null}');
      assert.equal(xclip("-o", "-t", "UTF8_STRING"), "héllo ☃ 1", "xclip reads what the program wrote");
      assert.equal(await p.ask("read-text"), 'ok "héllo ☃ 1"');

      assert.equal(await p.ask("write-secret top secret"), 'ok {"sensitive":true,"localOnly":true,"expiresInMs":null}');
      assert.equal(xclip("-o", "-t", "x-kde-passwordManagerHint"), "secret", "the password-manager hint is offered");

      assert.equal((await p.ask("write-all")).slice(0, 3), "ok ");
      assert.equal(xclip("-o", "-t", "text/html"), "<b>all</b>");
      assert.equal(xclip("-o", "-t", "text/uri-list"), "https://example.org/a\r\n");
      assert.equal(xclip("-o", "-t", "x-kde-passwordManagerHint"), "", "a later plain write drops the secret hint");
      const png = spawnSync(XCLIP, ["-selection", "clipboard", "-o", "-t", "image/png"], { env: session.env, maxBuffer: 1 << 26 }).stdout;
      assert.equal(sum(png), sum(pattern(1 << 20)), "a 1 MiB image reaches xclip through INCR, byte for byte");
      assert.equal(await p.ask("has image"), "ok true");
      assert.equal(await p.ask("has html"), "ok true");
      assert.equal(await p.ask("read-png"), `ok ${sum(pattern(1 << 20))}`);

      await xclipSet("UTF8_STRING", "from xclip ✓");
      assert.equal(await p.ask("read-text"), 'ok "from xclip ✓"', "the program reads what another client copied");
      assert.equal(await p.ask("has html"), "ok false");
      assert.equal(await p.ask("write-none"), "err UNSUPPORTED_OPTION");
      assert.equal(xclip("-o", "-t", "UTF8_STRING"), "from xclip ✓", "a write of nothing leaves the clipboard alone");
      const huge = pattern(3 << 20);
      await xclipSet("image/png", huge);
      assert.equal(await p.ask("read-png"), `ok ${sum(huge)}`, "3 MiB from xclip through INCR");

      assert.equal(await p.ask("clear"), "ok cleared");
      assert.equal(await p.ask("has text"), "ok false");
      assert.equal(await p.ask("expiry"), "err UNSUPPORTED_OPTION");
      await p.quit();
    } finally {
      await p?.close();
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`a Lapis program uses the real Wayland clipboard (ext-data-control), wl-copy / wl-paste are the ground truth (${mode})`, { skip: waylandSkip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    let p;
    try {
      copyFileSync(join(PKG, "test/linux/clipboard-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "clipboard");
      await session.startSway(SWAY);
      p = drive(exe, { ...session.env, LITH_CLIPBOARD: "wayland" });
      assert.equal(await p.ready(), "ready");
      assert.equal(await p.ask("write-text héllo ☃ wl"), 'ok {"sensitive":false,"localOnly":false,"expiresInMs":null}');
      assert.equal(session.run(WL_PASTE, ["--no-newline", "--type", "text/plain;charset=utf-8"]).stdout, "héllo ☃ wl");
      assert.equal((await p.ask("write-all")).slice(0, 3), "ok ");
      assert.equal(session.run(WL_PASTE, ["--no-newline", "--type", "text/html"]).stdout, "<b>all</b>");
      assert.equal(await p.ask("has image"), "ok true");
      // wl-copy without --foreground forks a daemon that inherits spawnSync pipes (60s timeout) and outlives the test.
      const wlCopy = spawn(WL_COPY, ["--foreground", "--type", "text/plain;charset=utf-8"], {
        env: session.env,
        stdio: ["pipe", "ignore", "ignore"],
        detached: process.platform !== "win32",
      });
      session.children.push(wlCopy);
      wlCopy.stdin.end("from wl-copy ✓");
      await until("wl-copy to own the clipboard", () => session.run(WL_PASTE, ["--no-newline", "--type", "text/plain;charset=utf-8"]).stdout === "from wl-copy ✓");
      assert.equal(await p.ask("read-text"), 'ok "from wl-copy ✓"');
      assert.equal(await p.ask("write-none"), "err UNSUPPORTED_OPTION");
      assert.equal(session.run(WL_PASTE, ["--no-newline", "--type", "text/plain;charset=utf-8"]).stdout, "from wl-copy ✓", "a write of nothing leaves the clipboard alone");
      assert.equal(await p.ask("clear"), "ok cleared");
      assert.equal(await p.ask("has text"), "ok false");
      await p.quit();
    } finally {
      await p?.close();
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("without a display the program's clipboard is UNSUPPORTED_OS (no in-process pretend clipboard)", { skip: missing([["Xvfb", XVFB, "put it on PATH"]]) }, async () => {
  const root = mkdtempSync(join(PKG, "test", ".e2e-"));
  const session = new Session();
  let p;
  try {
    copyFileSync(join(PKG, "test/linux/clipboard-main.ts"), join(root, "main.ts"));
    const exe = await build(root, LITH, "dev", "clipboard");
    p = drive(exe, { ...session.env, LITH_CLIPBOARD: "none" });
    assert.equal(await p.ready(), "ready");
    assert.equal(await p.ask("write-text x"), "err UNSUPPORTED_OS");
    assert.equal(await p.ask("has text"), "err UNSUPPORTED_OS");
    await p.quit();
  } finally {
    await p?.close();
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
