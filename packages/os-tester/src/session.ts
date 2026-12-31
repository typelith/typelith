import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { until } from "../../../tools/inspector/inspector-client.mjs";
import { decodePng } from "../../compiler/src/driver/inspector/png.ts";
import { ensureOsTesterArtifacts, ensureOsTesterHelper } from "./archive.ts";
import { assertLatencyBudgetCheck, assertQuiescentBudget } from "./assertions.ts";
import { injector, inspector, type Endpoint } from "./transport.ts";
import type { Delivered, KeyOptions, Modifiers, OsSessionOptions, OsTestSession, OsWindowInfo, TelemetrySnapshot } from "./types.ts";

/** From the start of the program to its first frame on the screen. */
const FIRST_FRAME_MS = 30000;

export function modifiers(input: Modifiers = []) {
  const names = Array.isArray(input) ? input : Object.entries(input).filter(([, on]) => on).map(([key]) => key);
  const flags = new Map([["shift", 1], ["ctrl", 2], ["alt", 4], ["meta", 8]]);
  let mask = 0;
  for (const name of names) {
    const bit = flags.get(name);
    assert(bit, "unknown modifier " + name);
    mask |= bit;
  }
  return mask;
}

export function clickCompletion(before: TelemetrySnapshot, count: number, expectFrame?: boolean) {
  let receivedAt: number | undefined;
  return (after: TelemetrySnapshot, now: number) => {
    if (after.osEventsReceived.click - before.osEventsReceived.click < count) return false;
    receivedAt ??= now;
    const painted = after.framesPresented > before.framesPresented;
    if (expectFrame === true || (expectFrame === undefined && painted))
      return painted && after.sampleCount > before.sampleCount;
    return now - receivedAt >= 60;
  };
}

export function gestureCompletion(
  cmd: string,
  before: TelemetrySnapshot,
  params: { count?: number; steps?: readonly unknown[]; magnifications?: readonly unknown[]; [key: string]: unknown } = {},
  expectFrame?: boolean,
) {
  if (cmd === "click") return clickCompletion(before, params.count ?? 1, expectFrame);
  if (cmd === "drag") {
    return (after: TelemetrySnapshot) =>
      after.osEventsReceived.click > before.osEventsReceived.click && after.framesPresented > before.framesPresented;
  }
  if (cmd === "scroll") {
    const needWheel = !Array.isArray(params.steps) || params.steps.length > 0;
    return (after: TelemetrySnapshot) =>
      (!needWheel || after.osEventsReceived.wheelTrackpad > before.osEventsReceived.wheelTrackpad) &&
      after.framesPresented > before.framesPresented;
  }
  if (cmd === "pinch") {
    const minMagnify = Math.max(1, Array.isArray(params.magnifications) ? params.magnifications.length : 1);
    return (after: TelemetrySnapshot) =>
      after.osEventsReceived.magnify - before.osEventsReceived.magnify >= minMagnify &&
      after.framesPresented > before.framesPresented;
  }
  return (after: TelemetrySnapshot) => after.framesPresented > before.framesPresented;
}

export function keyCompletion(before: TelemetrySnapshot, downCount: number, upCount = 0) {
  const targetDown = before.osEventsReceived.key + downCount;
  const targetUp = (before.osEventsReceived.keyUp ?? 0) + upCount;
  return (after: TelemetrySnapshot) =>
    after.osEventsReceived.key >= targetDown && (after.osEventsReceived.keyUp ?? 0) >= targetUp;
}

export { decodePng };
export function pixelDiff(before: Uint8Array, after: Uint8Array) {
  const a = decodePng(before), b = decodePng(after);
  assert.equal(a.w, b.w);
  assert.equal(a.h, b.h);
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2]) changed++;
  }
  return changed;
}

/** What the system answered the injector about this login session. */
export interface OsAccess { readonly preflight: boolean; readonly screenLocked?: boolean; readonly presents?: boolean | null }

/** Why OS events and real frames cannot be had here, or null. */
export function refusal(access: OsAccess): string | null {
  if (!access.preflight) return "no access to OS events: allow it in System Settings, Privacy & Security, Accessibility";
  if (access.screenLocked) return "no unlocked screen: nothing is presented while the desktop session is locked";
  // null is no clear answer: then the test runs, and says itself what it misses
  if (access.presents === false) return "no display that shows frames: Metal reports every frame of a plain window as not shown";
  return null;
}

const answers = new Map<string, Promise<OsAccess>>();
/** What the system says to `helper`, asked once: a loaded machine can answer differently the next time. */
export function osAccess(helper: string): Promise<OsAccess> {
  let answer = answers.get(helper);
  if (!answer) {
    const process = injector(helper);
    answers.set(helper, answer = (process.send("ping") as Promise<OsAccess>).finally(() => process.close()));
  }
  return answer;
}

/** Asks the system, before anything is started. */
export async function osRefusal(lithRoot = resolve(import.meta.dirname, "../../..")): Promise<string | null> {
  return refusal(await osAccess(ensureOsTesterHelper(lithRoot)));
}

export async function openOsSession(options: OsSessionOptions): Promise<OsTestSession> {
  const cwd = resolve(options.lithRoot ?? resolve(import.meta.dirname, "../../.."));
  assert(!(options.entry && options.project), "choose either entry or project");
  const project = resolve(cwd, options.entry ?? options.project ?? "packages/os-tester/fixtures/probe-app/tsconfig.json");
  const discovery = resolve(dirname(findPackageJSON(project, import.meta.url) ?? project), ".lith/dev.json");
  const { archive, helper } = ensureOsTesterArtifacts({ lithRoot: cwd });
  const refused = refusal(await osAccess(helper));
  if (refused !== null) throw Error(refused);
  const helperProcess = injector(helper);
  const env: NodeJS.ProcessEnv = { ...process.env, LITH_RECORD_PROFILE: "nobeat", ...options.env, LITH_UI_WINDOW: "1",
    LITH_UI_RENDERER: "platform", LITH_UI_GPU: "1", LITH_UI_BACKGROUND: "1",
    LITH_INSPECT_STATS: "1", LITH_UI_MAX_FPS: String(options.targetFps ?? 60) };
  for (const name of ["TEST_INPUT", "TEST_WHEEL", "PRESENT_TRACE", "PERF"]) delete env["LITH_UI_" + name];
  const dev = spawn(options.executable, [...options.args ?? [], "dev", "--inspect-brk=0",
    "--lib", archive, ...(options.entry ? [project] : ["--project", project]), "--jobs", "2",
    ...(options.appArgs?.length ? ["--", ...options.appArgs] : [])], { detached: true, cwd, env, stdio: "inherit" });
  const life = new AbortController();
  dev.on("error", reason => life.abort(reason));
  dev.on("exit", (code, signal) => life.abort(Error(`lith dev exited ${code ?? signal}`)));
  let client: Awaited<ReturnType<typeof inspector>> | undefined;
  let os: ReturnType<typeof injector> | undefined = helperProcess;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    os?.close();
    try { await client?.close(); } finally {
      life.abort();
      if (dev.pid) {
        const kill = (signal: NodeJS.Signals) => {
          try { process.kill(-dev.pid!, signal); }
          catch (e) { if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e; }
        };
        kill("SIGTERM");
        await delay(300);
        kill("SIGKILL");
      }
    }
  }

  try {
    const startup = AbortSignal.any([life.signal, AbortSignal.timeout(180000)]);
    const endpoint: Endpoint = await until(startup, () => {
      startup.throwIfAborted();
      if (!existsSync(discovery)) return;
      const info = JSON.parse(readFileSync(discovery, "utf8"));
      if (info.pid === dev.pid) return info;
    });
    client = await inspector(endpoint, life.signal);
    let measuring = false;
    let requests = 0;
    async function call<T>(method: string, params: object = {}): Promise<T> {
      life.signal.throwIfAborted();
      assert(!measuring, "CDP activity during Lith.osMeasure");
      requests++;
      try { return await client!.call(method, params) as T; }
      finally { requests--; }
    }
    await until(startup, async () => {
      const { isolates } = await call<{ isolates: { thread: number; state: string }[] }>("Lith.getIsolates");
      return isolates.some(i => i.thread === 0 && i.state === "waiting");
    });
    await call("Runtime.runIfWaitingForDebugger");
    const telemetry = () => call<TelemetrySnapshot>("Lith.osTelemetry");
    let seen: object = {};
    const shown = AbortSignal.any([life.signal, AbortSignal.timeout(FIRST_FRAME_MS)]);
    const window: OsWindowInfo = await until(shown, async () => {
      const w = await call<OsWindowInfo>("Lith.osWindow").catch(error => {
        if (/No UI on this target|Window unavailable/.test(String(error))) return undefined;
        throw error;
      });
      if (!w) return;
      if (!Number.isSafeInteger(w.pid) || w.pid <= 0 || !(w.contentW > 0 && w.contentH > 0)) return;
      assert.notEqual(w.pid, endpoint.pid, "refusing to target the inspector gateway");
      const frames = await telemetry();
      seen = { window: w, ...frames };
      return frames.framesPresented > 0 ? w : undefined;
    }).catch(error => {
      throw life.signal.aborted ? error : Error(`no frame was shown within ${FIRST_FRAME_MS} ms: ${JSON.stringify(seen)}`, { cause: error });
    });
    if (options.windowSize) assert.deepEqual({ width: window.contentW, height: window.contentH }, options.windowSize);
    const emptyDelivered: Delivered = {
      click: 0, wheel: 0, wheelCtrl: 0, pointerDown: 0, pointerMove: 0, lastDx: 0, lastDy: 0, zoomScale: 1,
    };
    async function evaluate(expression: string) {
      const reply = await call<{ result: { value: unknown }; exceptionDetails?: unknown }>("Runtime.evaluate",
        { expression, returnByValue: true, throwOnSideEffect: false });
      assert.equal(reply.exceptionDetails, undefined, JSON.stringify(reply.exceptionDetails));
      return reply.result.value;
    }
    async function snapshot() {
      const data = await telemetry();
      const tree = await call<{ nodes?: { name?: string }[] }>("Lith.getTree");
      const marker = tree.nodes?.find(n => typeof n.name === "string" && n.name.includes("OST:{"));
      let delivered = emptyDelivered;
      if (marker?.name) {
        const idx = marker.name.indexOf("OST:{");
        delivered = JSON.parse(marker.name.slice(idx + 4)) as Delivered;
      }
      return { ...data, tsEventsDelivered: delivered };
    }
    const point = (x: number, y: number) => ({ x: window.contentX + x, y: window.contentY + y });
    const send = (op: string, params: object) =>
      helperProcess.send(op, { pid: window.pid, win: window.windowNumber, ...params });
    async function gesture(cmd: string, params: { count?: number; [key: string]: unknown }, expectFrame?: boolean) {
      const before = await telemetry();
      await send(cmd, params);
      const complete = gestureCompletion(cmd, before, params, expectFrame);
      return await until(AbortSignal.timeout(3000), async () => {
        const after = await telemetry();
        return complete(after, performance.now()) ? after : undefined;
      }) as TelemetrySnapshot;
    }
    async function keyboard(downCount: number, upCount: number, post: () => Promise<unknown>) {
      const before = await telemetry();
      const complete = keyCompletion(before, downCount, upCount);
      await post();
      return await until(AbortSignal.timeout(3000), async () => {
        if (complete(await telemetry())) return snapshot();
        return undefined;
      });
    }
    const key = (keyCode: number, down: boolean, opts?: KeyOptions) =>
      send("key", { keyCode, down, modifiers: modifiers(opts?.modifiers) });
    return {
      evaluate, snapshot, close,
      getTree: options => call("Lith.getTree", options),
      async textStyle(text, options) {
        const { ancestor = 0, within } = options ?? {};
        interface Node { nodeId: number; name?: string; localName: string; nodeValue: string; children?: Node[] }
        const { root } = await call<{ root: Node }>("DOM.getDocument", { depth: -1 });
        function find(node: Node, parents: Node[]): Node | undefined {
          if (node.localName === "text" && node.children?.some(c => c.nodeValue === text) &&
              (!within || parents.some(p => p.name === within))) {
            return ancestor ? parents.at(-ancestor) : node;
          }
          for (const child of node.children ?? []) {
            const match = find(child, [...parents, node]);
            if (match) return match;
          }
          return undefined;
        }
        const node = find(root, []);
        if (!node) return;
        const { computedStyle } = await call<{ computedStyle: { name: string; value: string }[] }>(
          "CSS.getComputedStyleForNode", { nodeId: node.nodeId });
        return Object.fromEntries(computedStyle.map(({ name, value }) => [name, value]));
      },
      keyDown: (code, opts) => keyboard(1, 0, () => key(code, true, opts)),
      keyUp: (code, opts) => keyboard(0, 1, () => key(code, false, opts)),
      keyTap: (code, opts) => keyboard(1, 1, async () => {
        await key(code, true, opts);
        await key(code, false, opts);
      }),
      typeText: (text, opts) => {
        const count = Array.from(text).length;
        return keyboard(count, count, () =>
          send("typeText", { text, delayMs: opts?.delayMs ?? 0, modifiers: modifiers(opts?.modifiers) }));
      },
      async resetTelemetry() { await call("Lith.osTelemetry", { reset: true }); },
      async click(x, y, opts) {
        assert(Number.isSafeInteger(opts?.count ?? 1) && (opts?.count ?? 1) > 0, "expected a positive click count");
        const s = await gesture("click", { ...point(x, y), button: opts?.button === "right" ? 1 : 0,
          count: opts?.count ?? 1, modifiers: modifiers(opts?.modifiers) }, opts?.expectFrame);
        return s.worstStageBreakdown;
      },
      async drag(from, to, opts) {
        assert(opts?.device !== "touch", "macOS drag requires a mouse");
        const a = point(...from), b = point(...to);
        await gesture("drag", { fromX: a.x, fromY: a.y, toX: b.x, toY: b.y,
          steps: opts?.steps ?? 12, durationMs: opts?.durationMs ?? 200 });
        return snapshot();
      },
      async trackpadScroll(x, y, steps) {
        await gesture("scroll", { ...point(x, y),
          steps: steps.map(step => ({ ...step, modifiers: modifiers(step.modifiers) })) });
        return snapshot();
      },
      async trackpadPinch(x, y, magnifications, stepDelayMs) {
        await gesture("pinch", { ...point(x, y), magnifications, stepDelayMs });
        return snapshot();
      },
      async setWindowOccluded(occluded) {
        const result = await call<{ visible: boolean }>("Lith.osOcclusion", { occluded });
        assert.equal(result.visible, !occluded, "unexpected window visibility");
      },
      async capturePng(path) {
        const { data } = await call<{ data: string }>("Page.captureScreenshot", { format: "png", cursor: false });
        const bytes = Buffer.from(data, "base64");
        decodePng(bytes);
        writeFileSync(path, bytes);
      },
      async assertQuiescent(durationMs, budget) {
        assert(!measuring && requests === 0, "measurement requires an idle session");
        assert(Number.isFinite(durationMs) && durationMs > 0);
        measuring = true;
        try {
          const delta = await client!.call("Lith.osMeasure", { durationMs }) as { durationMs: number };
          assert(delta.durationMs >= durationMs, "incomplete idle interval");
          assertQuiescentBudget(delta as typeof delta & TelemetrySnapshot, budget);
        } finally { measuring = false; }
      },
      async assertLatencyBudget(budget) { assertLatencyBudgetCheck(await telemetry(), budget); },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
