// @lapisui/browser on Linux: test/linux/browser-main.ts built with `lith
// build` (dev and release, platform condition lith-linux) and run in a private desktop session: a dbus-daemon session
// bus, xdg-desktop-portal 1.22 with the gtk backend, and an http / https handler script registered in mimeapps.list.
// Ground truth: the URLs the handler script was really launched with (portal OpenURI → GIO → handler), and the loopback
// redirect the test itself calls as the identity provider. Needs Linux, busctl, Xvfb, dbus-daemon and the portal tools;
// otherwise reported NOT RUN, never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";
import { sessionSkip, startSession } from "../../../tools/platform-env/linux-session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skip = sessionSkip(["portal"]);

for (const mode of ["dev", "release"]) {
  test(`a lith program opens URLs and runs a loopback auth session through the real portal (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/browser-main.ts", mode, name: "browser" });
    const session = await startSession(["portal"]);
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      const child = spawn(built.exe, [], { env: session.env });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      const exited = new Promise((r) => child.on("exit", r));

      // the identity provider: answer each authorization URL the handler received
      const answered = new Set();
      const provider = setInterval(async () => {
        for (const line of session.opened()) {
          if (answered.has(line) || !line.startsWith("https://idp.example/")) continue;
          answered.add(line);
          const url = new URL(line);
          const callback = new URL(url.searchParams.get("redirect_uri"));
          const state = url.searchParams.get("state");
          if (state === "S-good") callback.search = `?code=abc&state=${state}`;
          else if (state === "S-bad") callback.search = "?code=abc&state=forged";
          else continue; // S-cancel: the user never comes back
          await fetch(callback).catch(() => {});
        }
      }, 100);
      let timer;
      const code = await Promise.race([exited, new Promise((r) => { timer = setTimeout(() => r("timeout"), 60000); })]);
      clearTimeout(timer);
      clearInterval(provider);
      assert.equal(code, 0, `${out}${err}`);

      assert.match(out, /^external external\nno fallback UNSUPPORTED_OS\nfile url UNSUPPORTED_OPTION\nfixed redirect UNSUPPORTED_OPTION\n/);
      assert.match(out, /\nauth good \?code=abc&state=S-good\nauth bad state SYSTEM_POLICY\nauth cancelled null\n$/);

      const opened = await session.waitOpened(4);
      // each URL starts a process of its own, and the first may write its line after the second
      const plain = opened.filter((l) => !l.startsWith("https://idp.example/")), asked = opened.filter((l) => l.startsWith("https://idp.example/"));
      assert.deepEqual(plain, ["https://example.org/a?x=1&y=2"], "the default browser handler got the URL through the portal");
      assert.deepEqual(asked.map((l) => new URL(l).searchParams.get("state")), ["S-good", "S-bad", "S-cancel"]);
      assert.ok(asked.every((l) => new URL(l).searchParams.get("redirect_uri").startsWith("http://127.0.0.1:")));
      assert.equal(opened.length, 4, "no other URL was opened (file:// and the missing fallback were refused before the portal)");
    } finally {
      await session.stop();
      built.cleanup();
    }
  });
}
