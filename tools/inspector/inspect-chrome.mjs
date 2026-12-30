// The DevTools of a real Chrome against a Lapis program under `lith dev --inspect-brk`: connect, stop at a breakpoint,
// read variables, look at the element tree and highlight a node, list network requests, and stay connected while the
// program dies and the next save starts it again.
//   LITH_HOME=PREFIX node --import ./packages/host-node/src/ts-loader.mjs tools/inspector/inspect-chrome.mjs [SCREENSHOT_DIR]
// Chrome runs headless with a profile of its own, deleted at the end. CHROME names the binary.
// Exit code: 0 all pass, 1 a failure, 2 no Chrome (nothing was run).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { connect, openSocket, until } from "./inspector-client.mjs";
import { launchPage } from "./inspect-page.mjs";

function findChrome() {
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome.exe"];
  const files = [process.env.CHROME, ...process.env.PATH.split(delimiter).flatMap(dir => names.map(n => join(dir, n))),
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"];
  return files.find(file => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } });
}

const program = (base, size) => `import { View } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";
function App() {
  return <View class="w-full h-full bg-white p-4"><View class="size-${size} bg-blue-500"/></View>;
}
const app = renderNativeTest(App, { width: 160, height: 120, mode: "vsync" });
let die = false;
async function loop() { for (;;) await app.frameAsync(); }
void loop();
function tick(input: number): number {
  const doubled = input * 2;
  if (die) throw new RangeError("told to die");
  return doubled;
}
setInterval(() => { tick(21); }, 100);
setInterval(() => { fetch("${base}/ping").then(r => r.text()).then(text => { die = text === "die"; }); }, 300);
`;
const STOP = program("", 0).split("\n").indexOf("  return doubled;") + 1;

/** What a person sees in the DevTools window, shadow trees included, and where. */
const helpers = `globalThis.seen = (() => {
  const walk = function* (n) {
    if (n.nodeType === 1 && (/^(STYLE|SCRIPT|TEMPLATE)$/.test(n.nodeName) || getComputedStyle(n).display === "none")) return;
    yield n;
    for (const c of [...(n.shadowRoot?.childNodes ?? []), ...n.childNodes]) yield* walk(c);
  };
  return {
    text: () => [...walk(document.body)].filter(n => n.nodeType === 3).map(n => n.data.trim()).filter(Boolean).join(" "),
    at: (selector, text) => {
      for (const n of walk(document.body)) if (n.nodeType === 1 && n.matches(selector) && n.textContent.replaceAll("\\u200b", "").includes(text)) {
        const r = n.getBoundingClientRect();
        if (r.width > 0) return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 };
      }
    },
  };
})(); 0`;

async function openChrome(t, chrome, url) {
  const profile = mkdtempSync(join(tmpdir(), "lith-inspect-chrome-"));
  t.after(() => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const child = spawn(chrome, ["--headless=new", "--user-data-dir=" + profile, "--remote-debugging-port=0", "--no-first-run",
    "--no-default-browser-check", "--window-size=1500,950", "about:blank"], { stdio: "ignore" });
  const exit = once(child, "exit");
  t.after(async () => { child.kill(); await exit; });
  const active = join(profile, "DevToolsActivePort");
  const [port, path] = await until(t.signal, () => {
    assert.equal(child.exitCode, null, "Chrome exited");
    const lines = existsSync(active) ? readFileSync(active, "utf8").split("\n") : [];
    return lines.length > 1 && lines;
  });
  const replies = new Map();
  let seq = 0;
  const ws = await openSocket("ws://127.0.0.1:" + port + path, t.signal, msg => replies.get(msg.id)?.(msg));
  const call = async (method, params = {}, sessionId) => {
    const id = ++seq;
    const reply = new Promise(resolve => { replies.set(id, resolve); });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
    const { error, result } = await reply;
    assert.equal(error, undefined, method + " " + JSON.stringify(error));
    return result;
  };
  const { targetId } = await call("Target.createTarget", { url });
  const { sessionId } = await call("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => call(method, params, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    assert.ok(!exceptionDetails, expression + "\n" + (exceptionDetails?.exception?.description ?? exceptionDetails?.text));
    return result.value;
  };
  await until(t.signal, () => evaluate("document.readyState === 'complete' && !!document.body"));
  await evaluate(helpers);
  await until(t.signal, () => evaluate("seen.text().includes('Sources')"));
  // Its place is for pictures of the page, which Lith does not stream.
  await evaluate(`import("devtools://devtools/bundled/core/common/common.js")
    .then(c => c.Settings.Settings.instance().createSetting("screencast-enabled", true).set(false))`);
  const ui = "import('devtools://devtools/bundled/ui/legacy/legacy.js')";
  return {
    version: (await call("Browser.getVersion")).product,
    /** Waits until the window shows every pattern. */
    async shows(...patterns) {
      let text;
      const soon = AbortSignal.any([t.signal, AbortSignal.timeout(30000)]);
      try { await until(soon, async () => { text = await evaluate("seen.text()"); return patterns.every(p => p.test(text)); }); }
      catch { assert.fail("DevTools does not show " + patterns.filter(p => !p.test(text)).join(", ") + ":\n" + text); }
      return text;
    },
    open: view => evaluate(`${ui}.then(m => m.ViewManager.ViewManager.instance().showView(${JSON.stringify(view)})).then(() => 0)`),
    async point(selector, text, press) {
      const at = await until(AbortSignal.any([t.signal, AbortSignal.timeout(30000)]),
        () => evaluate(`seen.at(${JSON.stringify(selector)}, ${JSON.stringify(text)})`)).catch(() => assert.fail(`DevTools has no ${selector} with ${text}`));
      await page("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
      if (press) for (const type of ["mousePressed", "mouseReleased"]) await page("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, ...at });
    },
    async key(key, code) {
      for (const type of ["keyDown", "keyUp"]) await page("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: code });
    },
    /** Opens the source file at a line, as a link in the console does. */
    reveal: (name, line) => until(t.signal, () => evaluate(`Promise.all([import("devtools://devtools/bundled/models/workspace/workspace.js"),
      import("devtools://devtools/bundled/core/common/common.js")]).then(async ([w, c]) => {
        const file = w.Workspace.WorkspaceImpl.instance().uiSourceCodes().find(f => f.url().endsWith(${JSON.stringify(name)}) && f.contentType().isScript());
        if (file) await c.Revealer.reveal(file.uiLocation(${line - 1}, 0));
        return !!file;
      })`)),
    async shot(file) { writeFileSync(file, Buffer.from((await page("Page.captureScreenshot")).data, "base64")); },
  };
}

async function main(shots) {
  const chrome = findChrome();
  if (!chrome) { console.log("NOT RUN: no Chrome (set CHROME)"); return 2; }
  if (shots) mkdirSync(shots, { recursive: true });
  const cleanup = [];
  const t = { signal: AbortSignal.timeout(300000), after: fn => cleanup.push(fn) };
  const passed = name => console.log("PASS  " + name);
  let devtools;
  const shot = name => shots && devtools?.shot(join(shots, name + ".png"));
  try {
    let answer = "pong";
    const server = createServer((_, res) => res.end(answer));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.close(); server.closeAllConnections(); });
    const base = "http://127.0.0.1:" + server.address().port;
    const { page, dir, err } = await launchPage(t, program(base, 12), { LITH_UI_RENDERER: "reference" });
    // Nobody else tells the program to start: DevTools does.
    devtools = await openChrome(t, chrome, page.devtoolsFrontendUrl);
    console.log(devtools.version);

    await devtools.open("sources");
    await devtools.reveal("main.tsx", STOP);
    await devtools.shows(/const doubled = input \* 2/);
    passed("connected, sources visible");

    await devtools.point(".cm-lineNumbers .cm-gutterElement", String(STOP), true);
    await devtools.shows(/Debugger paused|Paused on breakpoint/, /doubled\s*:?\s*42/, /input\s*:?\s*21/, /tick/);
    await shot("paused");
    passed("stopped at the breakpoint, variables input = 21, doubled = 42");
    await devtools.point(".cm-lineNumbers .cm-gutterElement", String(STOP), true);
    await devtools.key("F8", 119);
    await devtools.shows(/Not paused/);

    await devtools.open("elements");
    await devtools.shows(/<\s*view/);
    // A second client looks at the picture while DevTools highlights in it.
    const eye = await connect(page.webSocketDebuggerUrl, t.signal);
    t.after(() => eye.close());
    const picture = async () => (await eye.call("Page.captureScreenshot")).data;
    const plain = await picture();
    await devtools.point("li", "main.tsx:4:10");
    await until(AbortSignal.any([t.signal, AbortSignal.timeout(10000)]), async () => await picture() !== plain);
    await devtools.point("li", "main.tsx:4:10", true);
    await devtools.shows(/\.w-full\.h-full\.bg-white\.p-4/, /background-color/);
    await shot("elements");
    passed("element tree visible, hovering a node highlights it on screen, selecting it lists its styles");

    await devtools.open("network");
    await devtools.shows(/ping/, /200/);
    await shot("network");
    passed("the network panel lists /ping with status 200");

    answer = "die";
    await until(t.signal, () => err().includes('"code":"runtime_exit"'));
    answer = "pong";
    writeFileSync(join(dir, "main.tsx"), program(base, 16));
    await devtools.open("sources");
    await devtools.reveal("main.tsx", STOP);
    await devtools.shows(/size-16/);
    await devtools.point(".cm-lineNumbers .cm-gutterElement", String(STOP), true);
    const text = await devtools.shows(/Debugger paused|Paused on breakpoint/, /doubled\s*:?\s*42/);
    assert.doesNotMatch(text, /connection was closed|Reconnect/i);
    await shot("restarted");
    passed("the program exited, was saved and restarted: the same window stays connected and breakpoints still stop");
    await devtools.point(".cm-lineNumbers .cm-gutterElement", String(STOP), true);
    await devtools.key("F8", 119);
    await devtools.open("elements");
    await devtools.point("li", "main.tsx:4:10", true);
    await devtools.shows(/\.w-full\.h-full\.bg-white\.p-4/);
    await shot("restarted-elements");
    passed("the element tree and styles are the new program's");
    return 0;
  } catch (error) {
    console.error(error);
    await shot("failed")?.catch(() => {});
    return 1;
  } finally {
    for (const fn of cleanup.reverse()) await fn();
  }
}

if (import.meta.main) process.exit(await main(process.argv[2]));
