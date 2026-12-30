import { Args, integer } from "./args.ts";
import { cdpPosition, fileUrl } from "../inspector/source.ts";
import { decodePacket, encodePacket } from "../../host/cdp.ts";
import { parseDuration } from "../inspector/record-offline.ts";
import { replay } from "./replay.ts";
import { LONG_LIMIT_MS, session, type ControlIO } from "./control.ts";
import type { WatchSupport } from "../cli-host.ts";

export interface Control {
  call(method: string, params: object, isolate: number | undefined): Promise<unknown>;
  waitPaused(isolate: number | undefined): Promise<unknown>;
  resolve(path: string): string;
  save(path: string, base64: string): void;
}

function options(cmd: string): ArgsSpec {
  switch (cmd) {
    case "wait": return [["--paused"], ["--rev"]];
    case "logs": return [[], ["--level", "--since-rev"]];
    case "reload": return [["--hard"], []];
    case "tree": return [["--box", "--a11y"], []];
    case "shot": return [["--no-cursor"], ["-o", "--node"]];
    case "hover": return [["--out"], ["--role", "--name"]];
    case "drag": return [[], ["--ms"]];
    case "click": case "fill": case "scroll": case "press": return [[], ["--role", "--name"]];
    case "record": return [["--prev"], ["--fps", "--last"]];
    case "replay": return [["--no-reset"], ["--until"]];
    case "break": return [["--all"], ["--cond", "--hit", "--exception"]];
    case "locals": return [[], ["--frame", "--depth"]];
    case "mem": return [[], ["--len", "--frame"]];
    case "pause": case "resume": return [["--all"], []];
    default: return [[], []];
  }
}
type ArgsSpec = [string[], string[]];

function ref(s: string): string {
  if (!/^@e[1-9]\d*$/.test(s)) throw Error("Expected @eN");
  return s;
}

function coordinate(s: string | undefined): number {
  if (s === undefined || !/^\d+(\.\d+)?$/.test(s)) throw Error("Expected a nonnegative coordinate");
  return Number(s);
}

// A drag end is a short reference or a window point "x,y".
function endpoint(s: string | undefined): object {
  const m = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(s ?? "");
  return m ? { x: Number(m[1]), y: Number(m[2]) } : { node: ref(s ?? "") };
}

async function breakpoint(a: Args, host: Control, call: (method: string, params: object) => Promise<unknown>): Promise<unknown> {
  const action = a.words[0];
  const state = a.get("--exception");
  const condition = a.get("--cond");
  const hit = a.number("--hit");
  if (state || action === "list" || action === "rm") {
    if (condition || hit !== undefined || (a.has("--all") && action !== "rm")) throw Error("Invalid breakpoint options");
    if (state) {
      a.count(0);
      if (!["uncaught", "all", "off"].includes(state)) throw Error("Invalid exception policy");
      await call("Debugger.enable", {});
      return call("Debugger.setPauseOnExceptions", { state: state === "off" ? "none" : state });
    }
    if (action === "list") { a.count(1); return call("Lith.getBreakpoints", {}); }
    if (a.has("--all")) { a.count(1); return call("Lith.clearBreakpoints", {}); }
    a.count(2);
    return call("Debugger.removeBreakpoint", { breakpointId: a.words[1] });
  }
  a.count(1);
  const m = /^(.+?):([1-9]\d*)(?::([1-9]\d*))?$/.exec(action!);
  if (!m || hit === 0 || a.has("--all")) throw Error("Expected file:line[:column] and positive hit count");
  const url = fileUrl(host.resolve(m[1]!));
  const pos = cdpPosition(integer(m[2]!), integer(m[3] ?? "1"));
  await call("Debugger.enable", {});
  // Hit counters must live with the gateway's persistent breakpoint policy.
  if (hit !== undefined) return call("Lith.setHitBreakpoint", { url, ...pos, condition, hit });
  return call("Debugger.setBreakpointByUrl", { url, ...pos, condition });
}

interface Binding { name: string; value?: object }
type Query = (method: string, params: object) => Promise<unknown>;

async function step(host: Control, call: Query, thread: number | undefined, method: string): Promise<unknown> {
  const before = await call("Lith.getLocals", {}) as { result: Binding[] };
  await call(method, {});
  const stopped = await host.waitPaused(thread) as { target?: { thread: number } };
  if (!stopped.target) return stopped;
  const id = stopped.target.thread;
  const stack = await host.call("Lith.getStack", {}, id) as { callFrames: { location: { scriptId: string; lineNumber: number } }[] };
  const after = await host.call("Lith.getLocals", {}, id) as { result: Binding[] };
  const changes: { name: string; before?: object | undefined; after?: object | undefined }[] = [];
  for (const name of new Set([...before.result, ...after.result].map(v => v.name))) {
    const a = before.result.find(v => v.name === name)?.value;
    const b = after.result.find(v => v.name === name)?.value;
    // Each read hands out new handles: an object is the same if all but its handle is
    const seen = (v: object | undefined): string => encodePacket([v && { ...v, objectId: undefined }]);
    if (seen(a) !== seen(b)) changes.push({ name, before: a, after: b });
  }
  const location = stack.callFrames[0]!.location;
  const src = await host.call("Debugger.getScriptSource", { scriptId: location.scriptId }, id) as { scriptSource: string };
  const start = Math.max(0, location.lineNumber - 2);
  return { ...stopped, location, changes, firstLine: start + 1, source: src.scriptSource.split("\n").slice(start, location.lineNumber + 3) };
}

async function memory(call: Query, params: object): Promise<object> {
  const result = await call("Lith.readMemory", params) as { data?: string };
  if (!result.data) return result;
  const bytes = Uint8Array.fromBase64(result.data);
  const dump: string[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    let hex = "", ascii = "";
    for (const b of bytes.subarray(i, i + 16)) {
      hex += b.toString(16).padStart(2, "0") + " ";
      ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : ".";
    }
    dump.push(i.toString(16).padStart(8, "0") + "  " + hex.padEnd(48) + " " + ascii);
  }
  return { ...result, dump };
}

export async function inspect(host: Control, argv: readonly string[]): Promise<unknown> {
  const cmd = argv[0] ?? "";
  const [flags, values] = options(cmd);
  const a = new Args(argv.slice(1), flags, ["--isolate", ...values]);
  const thread = a.number("--isolate");
  const call = (method: string, params: object = {}) => host.call(method, params, thread);
  const [first = "", second = ""] = a.words;
  switch (cmd) {
    case "invoke": {
      a.count(1, 2);
      if (!/^[A-Za-z]+\.\w+$/.test(first)) throw Error("Expected Domain.method");
      const params = decodePacket(second || "{}");
      if (!params || typeof params !== "object" || Array.isArray(params)) throw Error("Expected a JSON object");
      return call(first, params);
    }
    case "break": return breakpoint(a, host, call);
    case "status": a.count(0); return call("Lith.getStatus");
    case "isolates": a.count(0); return call("Lith.getIsolates", { heap: true });
    case "isolate":
      a.count(1);
      if (thread !== undefined) throw Error("Conflicting isolate selection");
      return host.call("Lith.selectIsolate", {}, integer(first));
    case "wait":
      a.count(0);
      if (a.has("--rev") && a.has("--paused")) throw Error("Choose revision or pause");
      if (a.has("--paused")) return host.waitPaused(thread);
      return call("Lith.awaitRevision", { revision: a.number("--rev") });
    case "logs":
      a.count(0);
      return call("Lith.getLogs", { level: a.get("--level"), sinceRevision: a.number("--since-rev") });
    case "reload": a.count(0); return call("Lith.reload", { hard: a.has("--hard") });
    case "stack": a.count(0); return call("Lith.getStack");
    case "locals":
      a.count(0);
      return call("Lith.getLocals", { frame: a.number("--frame") ?? 0, depth: a.number("--depth") ?? 1 });
    case "mem": {
      a.count(1);
      const length = a.number("--len") ?? 16;
      if (!length) throw Error("Expected positive length");
      if (/^0x[\da-f]+$/i.test(first)) return memory(call, { address: first, length });
      if (first.startsWith("@")) return memory(call, { objectId: first.slice(1), length });
      const stack = await call("Lith.getStack") as { callFrames: { callFrameId: string }[] };
      const frameId = stack.callFrames[a.number("--frame") ?? 0]?.callFrameId;
      if (!frameId) throw Error("No such frame");
      return memory(call, { frameId, binding: first, length });
    }
    case "eval":
      a.count(1);
      return call("Runtime.evaluate", { expression: first, throwOnSideEffect: false });
    case "pause": case "resume": {
      a.count(0);
      const method = cmd === "pause" ? "Debugger.pause" : "Debugger.resume";
      if (!a.has("--all")) return call(method);
      if (thread !== undefined) throw Error("Choose --all or -i");
      const list = await call("Lith.getIsolates") as { isolates: { thread: number; state: string }[] };
      return Promise.all(list.isolates.filter(t => (t.state === "paused") === (cmd === "resume"))
        .map(async t => ({ thread: t.thread, result: await host.call(method, {}, t.thread) })));
    }
    case "step":
      a.count(0, 1);
      if (!["", "over", "into", "out"].includes(first)) throw Error("Expected over, into or out");
      return step(host, call, thread, first === "into" ? "Debugger.stepInto" : first === "out" ? "Debugger.stepOut" : "Debugger.stepOver");
    case "tree": case "lint": case "shot": {
      a.count(0);
      if (a.has("--box") && a.has("--a11y")) throw Error("Choose --box or --a11y");
      const node = a.get("--node");
      if (node) ref(node);
      const barrier = await call("Lith.awaitRevision") as { state: string };
      if (barrier.state === "PAUSED") return barrier;
      if (cmd === "tree") return call("Lith.getTree", { box: a.has("--box"), a11y: a.has("--a11y") });
      if (cmd === "lint") return call("Lith.lintLayout");
      // Readback has no hardware cursor: the target paints it unless asked not to (golden-frame comparisons).
      const shot = await call("Page.captureScreenshot", { node, format: "png", cursor: !a.has("--no-cursor") }) as { data: string; cursor?: object };
      const path = a.get("-o");
      if (!path) return shot;
      host.save(path, shot.data);
      return { path, cursor: shot.cursor };
    }
    case "record": {
      a.count(1);
      if (first === "start") {
        if (a.has("--last") || a.has("--prev")) throw Error("Invalid record start options");
        return call("Lith.recordStart", { fps: a.number("--fps") });
      }
      if (a.has("--fps")) throw Error("--fps belongs to record start");
      if (first === "stop") return call("Lith.recordStop", {});
      if (first !== "dump") throw Error("Expected start, stop or dump");
      const last = a.get("--last");
      return call("Lith.recordDump", { last: last === undefined ? undefined : parseDuration(last) });
    }
    case "replay": {
      a.count(1);
      return replay(call, first, a.number("--until"), !a.has("--no-reset"));
    }
    case "hover": case "move": case "drag": {
      const role = a.get("--role"), name = a.get("--name");
      if (!!role !== !!name) throw Error("Supply both --role and --name");
      let params: object;
      if (cmd === "move") { a.count(2); params = { action: "move", x: coordinate(first), y: coordinate(second) }; }
      else if (cmd === "drag") { a.count(2); params = { action: "drag", from: endpoint(first), to: endpoint(second), ms: a.number("--ms") ?? 250 }; }
      else if (a.has("--out")) { a.count(0); if (role) throw Error("Choose --out or a target"); params = { action: "hoverOut" }; }
      else { a.count(role ? 0 : 1); params = { action: "hover", ...(role ? { role, name } : { node: ref(first) }) }; }
      const before = await call("Lith.awaitRevision") as { state: string };
      if (before.state === "PAUSED") return before;
      const action = await call("Lith.interact", params) as { state: string; revision: number };
      if (action.state === "PAUSED") return action;
      return call("Lith.awaitRevision", { revision: action.revision });
    }
    case "click": case "fill": case "press": case "scroll": {
      const role = a.get("--role"), name = a.get("--name");
      if (!!role !== !!name) throw Error("Supply both --role and --name");
      const offset = role ? 0 : 1;
      a.count(offset + (cmd === "click" ? 0 : 1));
      const selector = role ? { role, name } : { node: ref(first) };
      const before = await call("Lith.awaitRevision") as { state: string };
      if (before.state === "PAUSED") return before;
      const action = await call("Lith.interact", { action: cmd, ...selector, value: a.words[offset] }) as { state: string; revision: number };
      if (action.state === "PAUSED") return action;
      return call("Lith.awaitRevision", { revision: action.revision });
    }
    default: throw Error("Unknown inspect command " + cmd);
  }
}

export function inspectCommand(io: ControlIO, cwd: string, watch: WatchSupport, args: readonly string[],
  timeout = 30000): Promise<unknown> {
  // A replay restarts the target and plays a whole tape: it is not a 30 s request.
  return session(io, cwd, watch, control => inspect(control, args), args[0] === "replay" ? LONG_LIMIT_MS : timeout);
}
