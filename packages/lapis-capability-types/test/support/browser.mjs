// Host modules in a real browser, headless and with its own profile. $CHROME names it.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const chrome = process.env.CHROME;
export const skip = chrome ? false : "NOT RUN: $CHROME names no browser";
const packages = resolve(import.meta.dirname, "../../..");
const imports = {
  "@lapisui/capability-types": "/lapis-capability-types/src/index.ts", "@lapisui/capability-types/feed": "/lapis-capability-types/src/feed.ts", "@lapisui/capability-types/playback-web": "/lapis-capability-types/src/playback-web.ts",
  "@typelith/bindgen-runtime/error": "/bindgen-runtime/src/error.ts", "@typelith/bindgen-runtime/transport": "/bindgen-runtime/src/transport.ts", "@typelith/bindgen-runtime/bytes": "/bindgen-runtime/src/bytes.ts",
};

/** Runs `body` (the inside of an async function, with `openAudioPlayer`, `openVideoPlayer`, `tone(seconds)` and `elements`, the audio elements made) and gives what it returns. */
export async function inBrowser(t, flags, body) {
  const answer = Promise.withResolvers();
  const page = `<!doctype html><script type="importmap">${JSON.stringify({ imports })}</script><script type="module">
    import { openAudioPlayer } from "/audio/src/host/web.ts";
    import { openVideoPlayer } from "/video/src/host/web.ts";
    const elements = [], Real = Audio;
    globalThis.Audio = class { constructor(url) { const made = new Real(url); elements.push(made); return made; } };
    function tone(seconds) {
      const rate = 8000, n = seconds * rate, v = new DataView(new ArrayBuffer(44 + 2 * n));
      const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
      text(0, "RIFF"); v.setUint32(4, 36 + 2 * n, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, 2 * rate, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, 2 * n, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + 2 * i, 4000 * Math.sin(i / 3), true);
      return URL.createObjectURL(new Blob([v.buffer], { type: "audio/wav" }));
    }
    const answer = await (async () => { ${body} })().catch(e => ({ thrown: String(e?.stack ?? e) }));
    await fetch("/answer", { method: "POST", body: JSON.stringify(answer) });
  </script>`;
  const server = createServer(async (request, response) => {
    if (request.url === "/answer") {
      let text = "";
      for await (const part of request) text += part;
      response.end();
      return answer.resolve(JSON.parse(text));
    }
    if (request.url === "/") return response.setHeader("content-type", "text/html").end(page);
    try {
      const asked = join(packages, new URL(request.url, "http://localhost").pathname);
      // As in TypeScript, an import of ./x.js names x.ts.
      const file = existsSync(asked) ? asked : asked.replace(/\.js$/, ".ts");
      const source = stripTypeScriptTypes(readFileSync(file, "utf8"));
      response.setHeader("content-type", "text/javascript").end(source);
    } catch (e) {
      response.writeHead(404).end();
      // A module that is not there leaves the page without a script, and the test would only run out of time.
      if (/\.[jt]s$/.test(request.url)) answer.reject(new Error(`the page asked for ${request.url}: ${e.message}`));
    }
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const profile = mkdtempSync(join(tmpdir(), "lith-audio-web-"));
  const browser = spawn(chrome, ["--headless", "--no-sandbox", "--no-first-run", "--mute-audio", `--user-data-dir=${profile}`, ...flags, `http://127.0.0.1:${server.address().port}/`], { stdio: "ignore" });
  const ended = new Promise(done => browser.once("close", done));
  browser.once("error", answer.reject);
  t.after(async () => {
    browser.kill();
    await ended;
    server.closeAllConnections();
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return Promise.race([answer.promise, ended.then(() => { throw new Error("the browser ended"); })]);
}

