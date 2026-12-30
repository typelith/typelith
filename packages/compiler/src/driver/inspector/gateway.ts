import { Elements, locals, type Pause, type Query } from "./agent.ts";
import { debugRows } from "../../emit/functions/m5-function.ts";
import { DebugInfo } from "../../emit/debug/m5-debug.ts";
import type { MirInstance } from "../../mir/optimization/m3-instantiate.ts";
import { sha256Bytes } from "../../hir/shared/hash.ts";
import type { CompileEval, EvalArena } from "./eval-jit.ts";
import { fileUrl } from "./source.ts";
import { type CdpRequest, product, protocolVersion, protocol, targetCommand, parseRequest, encodePacket } from "../../host/cdp.ts";
import { RPC_ERROR, TARGET_ERRORS, rpcClient, type InspectorPeer, type InspectorSession } from "./rpc.ts";
import { SnapshotStream } from "./stream.ts";
import { HotBarrier, HotInbox, type DevPeer } from "./hot.ts";
import { Recorder, type Probe, pollFrameStatus } from "./recorder.ts";
import type { Interaction } from "./record-trace.ts";
import type { RecordFs } from "./record-trace.ts";
import type { SourceCheck } from "../commands/control.ts";
import type { FrontendSuccessOutput } from "../../fe/session-types.ts";
// Transport adapters own sockets. A single driver-owned gateway survives
// process replacement. Each frontend has independent subscriptions and sessions.
export interface Peer {
  send(text: string): void;
  close(): void;
}
export interface Handler {
  message(text: string): void;
  closed(): void;
}
export interface InspectorServer {
  port: number;
  endpoint: string;
  key: string;
  controlToken: string;
  pid: number;
  close(): Promise<void>;
}
export type ListenInspector = (port: number, endpoint: string, gateway: InspectorGateway) => Promise<InspectorServer>;

interface Target {
  arena?: EvalArena;
  name: string;
  url: string;
  paused: boolean;
  snapshot?: Pause;
  elements: Elements;
  frame?: number;
  cursor?: object;
  /** The frame a reader waits for: the one after an edit began, or the one an interaction caused. */
  expected?: number;
  /** When an applied edit has had its time to draw. It may not have changed the picture. */
  drawnBy?: number;
  skipResume?: boolean;
  thread: number;
  id: number;
  peer: DevPeer;
  waiting: boolean;
}
interface Attachment {
  target: Target;
  node: boolean;
  runtime: boolean;
  waits: boolean;
}
interface Status {
  revision: number;
  state: string;
  diagnostics: readonly unknown[];
  diagnostic?: string | undefined;
  entry?: string;
}
interface RpcFailure { code: number; message: string; data?: unknown }
interface DebugPolicy {
  enabled: boolean;
  pause?: CdpRequest;
  breakpoints: Map<string, CdpRequest>;
}
interface Frontend {
  /** A request of this command waits for a build: it hears how the build goes (`Lith.statusChanged`). */
  follows: boolean;
  control: boolean;
  owner: string;
  socket: InspectorPeer;
  page: boolean;
  runtime: boolean;
  startup: CdpRequest[];
  /** What this client switched on or set on the main isolate, by method. A replacement process hears it again. */
  discover: boolean;
  chrome: boolean;
  node: boolean;
  chromeWait: boolean;
  nodeWait: boolean;
  sessions: Map<string, Attachment>;
  /** The style sheets this client was told of. They end with the program. */
  sheets: Set<string>;
}
type ReplyDestination =
  | { kind: "wire"; client: Frontend; id: number; accepted?: (() => void) | undefined }
  | { kind: "query"; client: Frontend | undefined; finish: (result: unknown, error?: RpcFailure) => void };
type Route = ReplyDestination & { owner: string; target: Target; session: string | undefined; stream?: SnapshotStream };

/** Settles once: by its reply, by `timer`, or by the end of its target, session or client. */
type Pending = Route & { method: string; timer: ReturnType<typeof setTimeout> | undefined };

/** How long a target may stay silent: for a request in total, for a stream between two frames. */
const SILENCE_MS = 30_000;
/** How long an applied edit may take to present a frame before readers take the picture as it is. */
const APPLIED_FRAME_MS = 1000;

/** Infinity where the program or the user decides how long the answer takes. */
function deadlineMs(method: string, params: object): number {
  const p = params as { durationMs?: unknown; throwOnSideEffect?: unknown };
  switch (method) {
    case "HeapProfiler.takeHeapSnapshot": return Infinity; // Collection and graph building precede the first frame.
    case "Lith.osMeasure": return SILENCE_MS + (typeof p.durationMs === "number" ? Math.max(0, p.durationMs) : 0);
    case "Runtime.evaluate":
    case "Runtime.callFunctionOn":
    case "Debugger.evaluateOnCallFrame": return p.throwOnSideEffect === false ? Infinity : SILENCE_MS;
    default: return SILENCE_MS;
  }
}

const SETTINGS = ["Debugger.setBreakpointsActive", "Debugger.setAsyncCallStackDepth", "Network.emulateNetworkConditions",
  "Network.emulateNetworkConditionsByRule", "Network.overrideNetworkState", "Profiler.setSamplingInterval"];
/** Whether a client expects `method` to outlive the process. Breakpoint policies keep Debugger.enable themselves. */
function lasting(method: string): boolean {
  return SETTINGS.includes(method) || (method.endsWith(".enable") && method !== "Debugger.enable");
}

export class InspectorGateway {
  inspect = true;
  compileEval?: CompileEval;
  channel = new HotInbox();
  upgrade?: () => Promise<void>;
  private upgrading: Promise<void> | undefined;
  reload?: (hard: boolean) => void;
  /** Whether the user sources on disk are those the last round read. */
  sourcesCurrent?: () => boolean;
  /** What the last round found in the sources; undefined when it could not tell. The state of the program is `status`. */
  checked?: () => SourceCheck | undefined;
  /** What the session watches: a `lith check --watch` it answers waits for the same files. */
  inputs?: () => object;
  captureLogs = false;
  private current: Status = { revision: 0, state: "building", diagnostics: [] };
  private updates = new Set<() => void>();
  /** The settings in force, in the order the target accepted them: a client's own, or, as the network's, the last one's. */
  private settings: { readonly client: Frontend; readonly domain: string; readonly req: CdpRequest }[] = [];
  private records: { revision: number; level: string; message: string; thread?: number | undefined }[] = [];
  private hits = new Map<string, number>();
  /** The flight recorder, set by `enableRecords`. */
  recorder?: Recorder;
  private beat?: ReturnType<typeof setInterval>;
  private watchdog?: ReturnType<typeof setInterval>;
  private readonly emptied: (() => void)[] = [];
  private logged = 0;
  /** When the latest frame from a target reached the message handler (after the transport decoded and verified it). */
  private arrivedAt = 0;
  private thrown = 0;
  get status(): Status { return this.current; }
  set status(value: Status) {
    const began = value.revision !== this.current.revision && value.state === "building";
    for (const t of this.targets.values()) {
      if (began && t.frame !== undefined) { t.expected = t.frame + 1; delete t.drawnBy; }
      if (value.state === "apply") t.drawnBy = performance.now() + APPLIED_FRAME_MS;
      // Every other end of a round (error, unchanged, rollback) leaves the old picture.
      else if (value.state !== "building") delete t.expected;
    }
    this.current = value;
    if (value.state !== "building") this.log(value.state === "error" ? "error" : "info",
      value.diagnostics.length ? encodePacket(value.diagnostics) : value.state);
    for (const c of this.clients) if (c.follows) this.tell(c);
    for (const wake of this.updates) wake();
  }

  private tell(c: Frontend): void {
    const { state, revision } = this.current;
    this.send(c, { method: "Lith.statusChanged", params: { state, revision } });
  }

  /** `c` waits for a round that runs now or is about to. */
  private follow(c: Frontend): void {
    c.follows = true;
    if (this.current.state === "building") this.tell(c);
  }

  log(level: string, message: string, thread?: number): void {
    this.logged++;
    this.records.push({ revision: this.current.revision, level, message: message.slice(0, 16384), thread });
    if (this.records.length > 1024) this.records.shift();
  }

  readonly hot = new HotBarrier();
  private server?: InspectorServer;
  private url: string;
  private gui: boolean;
  private waitMain: boolean;
  private sequence = 0;
  private clients = new Set<Frontend>();
  // The control owner belongs to the authenticated worktree, not to an
  // individual CLI invocation. IDE owners are released on disconnect.
  private policies = new Map<string, DebugPolicy>();
  private focus = 0;
  private pending = new Map<number, Pending>();
  private targets = new Map<number, Target>();

  private images: { url: string }[] = [];

  /** VS Code names a file by a pattern, often before the program has it. "" until a module matches. */
  private urlOf(pattern: string): string {
    const re = new RegExp(pattern);
    return this.images.find(i => re.test(i.url))?.url ?? "";
  }

  /** Every script of the round `fe`; for a patch, the ones it has bodies of. */
  registerImage(generation: number, { sourceBytes, moduleFiles }: Pick<FrontendSuccessOutput, "sourceBytes" | "moduleFiles">, bodies: readonly MirInstance[]): void {
    if (generation === 0) this.images = [];
    const functions = new Map<string, MirInstance[]>();
    for (const inst of bodies) {
      const key = inst.module.moduleKey;
      let list = functions.get(key);
      if (!list) functions.set(key, list = []);
      list.push(inst);
    }
    for (const [key, bytes] of sourceBytes ?? []) {
      if (generation && !functions.has(key)) continue;
      // The modules of the standard library have no file to show
      const file = moduleFiles?.get(key)?.file;
      if (file === undefined) continue;
      const url = fileUrl(file);
      const sites = (functions.get(key) ?? []).map(inst => ({
        def: inst.func.defIdx, rows: debugRows(inst.func.body, new DebugInfo(key, inst.module.lineStarts, bytes)),
      }));
      const image = { key, generation, url, sites, hash: sha256Bytes(bytes), source: new TextDecoder().decode(bytes) };
      this.images.push(image);
      for (const target of this.targets.values()) this.image(target, image);
    }
    for (const [owner, policy] of this.policies) for (const { params: p } of policy.breakpoints.values()) {
      if (p?.urlRegex === undefined || p.url !== "") continue;
      p.url = this.urlOf(p.urlRegex);
      if (p.url !== "") for (const target of this.targets.values()) {
        this.command(target, owner, "Debugger.removeBreakpoint", { breakpointId: p.breakpointId });
        this.command(target, owner, "Debugger.setBreakpointByUrl", p);
      }
    }
  }

  discardImage(generation: number): void {
    for (const target of this.targets.values()) {
      target.peer.send({ version: 1, type: "dev.command", id: 0, method: "discardImage", context: target.id, owner: "", params: { generation } });
    }
  }

  private image(target: Target, image: object): void {
    target.peer.send({ version: 1, type: "dev.command", id: 0, method: "image", context: target.id, owner: "", params: image });
  }

  /** Keep the ring buffer and every recording under `root` (`<projectRoot>/.lith/records`). Safe to call again on a reused gateway. */
  enableRecords(fs: RecordFs, root: string, profile = ""): void {
    if (this.recorder) return;
    let recorder: Recorder;
    try { recorder = new Recorder(fs, { now: () => performance.now(), sleep: ms => new Promise<void>(resolve => setTimeout(resolve, ms)) }, root, () => Date.now()); }
    catch (e) { this.log("error", "flight recorder unavailable: " + String((e as Error).message ?? e)); return; }
    recorder.probe = () => {
      const target = this.targets.get(this.focus) ?? this.targets.get(0);
      return target && !target.paused ? this.probe(target) : undefined;
    };
    this.recorder = recorder;
    // A person's pointer is on the tape too: ask for it twice a second while the recorder has a live target.
    if (profile !== "nobeat") this.beat = setInterval(() => { void recorder.beat(); }, 500);
    // LITH_RECORD_PROFILE=1 (or nobeat): note every time the driver's own event loop did not come back for 100 ms.
    if (profile !== "") {
      let last = performance.now();
      this.watchdog = setInterval(() => {
        const now = performance.now();
        if (now - last > 150) recorder.mark("driver event loop was away " + Math.round(now - last - 50) + " ms");
        last = now;
      }, 50);
    }
  }

  private pollFrameStatus(query: Query) {
    return pollFrameStatus(() => query("Lith.frameStatus", {}), this.recorder);
  }

  private probe(target: Target): Probe {
    const query = this.query(undefined, target);
    return {
      status: () => this.pollFrameStatus(query),
      shot: async () => {
        const sent = Date.now();
        const reply = await query("Page.captureScreenshot", { format: "png", cursor: true }) as { data: string | Uint8Array; hash?: string; handledAt?: number; waitedMs?: number; doneAt?: number };
        const received = Date.now(), arrived = this.arrivedAt;
        const timing = reply.handledAt === undefined ? undefined : { sent, handled: reply.handledAt, waited: reply.waitedMs ?? 0, done: reply.doneAt ?? 0, arrived, received };
        return { png: typeof reply.data === "string" ? Uint8Array.fromBase64(reply.data) : reply.data, hash: reply.hash, timing };
      },
      layout: async after => {
        const { issues, shift } = await target.elements.handle(query, "Lith.lintLayout", { limit: 400 }, after && { done: after }) as {
          issues: { ref: string; parent: string }[];
          shift?: { ref: string; from: number[]; to: number[] };
        };
        if (shift) this.recorder?.mark("LAYOUT_SHIFT " + shift.ref + " " + shift.from.join(",") + " -> " + shift.to.join(","));
        return { overflow: issues.map(i => i.ref + ">" + i.parent), shifted: !!shift };
      },
      // Read once: without a control client, whose leaving does it, nobody else would end this look.
      tree: async () => {
        try { return await target.elements.signature(query); }
        finally { if (![...this.clients].some(c => c.control) && this.targets.get(target.thread) === target) this.command(target, "control", "DOM.disable"); }
      },
    };
  }

  private constructor(url: string, gui: boolean, wait: boolean) {
    this.url = url;
    this.gui = gui;
    this.waitMain = wait;
  }

  static async open(listen: ListenInspector, port: number, endpoint: string, url: string, gui: boolean, wait: boolean) {
    const gateway = new InspectorGateway(url, gui, wait);
    gateway.server = await listen(port, endpoint, gateway);
    return gateway;
  }

  env(hot: boolean): Record<string, string> {
    return { LITH_DEV_ENDPOINT: this.endpoint, LITH_DEV_KEY: this.key, LITH_DEV_HOT: hot ? "1" : "0" };
  }

  get key(): string { return this.server!.key; }
  get controlToken(): string { return this.server!.controlToken; }
  get pid(): number { return this.server!.pid; }
  get port(): number { return this.server!.port; }
  get endpoint(): string { return this.server!.endpoint; }

  private info(type: string, targetId = type) {
    return { targetId, type, title: "Lith " + targetId, url: this.url, attached: this.clients.size > 0, canAccessOpener: false };
  }

  private views() {
    return this.gui ? [this.info("page"), this.info("node")] : [this.info("node")];
  }

  private workerInfo(t: Target) { return this.info("worker", "worker-" + t.id); }

  private infos() {
    const infos = this.views();
    for (const t of this.targets.values()) if (t.thread !== 0) infos.push(this.workerInfo(t));
    return infos;
  }

  allowed(host: string | null | undefined, origin: string | null | undefined): boolean {
    return (host === "127.0.0.1:" + this.port || host === "localhost:" + this.port) &&
      (origin == null || origin === "devtools://devtools" || origin === "chrome-devtools://devtools");
  }

  accepts(path: string): boolean { return path === "/rpc/" + this.controlToken || (this.inspect && (path === "/node" || (this.gui && path === "/page"))); }

  discovery(path: string): string | undefined {
    if (!this.inspect) return undefined;
    const address = "127.0.0.1:" + this.port;
    if (path === "/json/version") return encodePacket({
      Browser: product, "Protocol-Version": protocolVersion, webSocketDebuggerUrl: "ws://" + address + "/node",
    });
    if (path === "/json/protocol") return protocol();
    if (path !== "/json" && path !== "/json/list") return undefined;
    return encodePacket(this.views().map(v => {
      const ws = address + "/" + v.targetId;
      const frontend = v.type === "node" ? "js_app" : "inspector";
      return { id: v.targetId, type: v.type, title: v.title, url: v.url,
        webSocketDebuggerUrl: "ws://" + ws,
        devtoolsFrontendUrl: "devtools://devtools/bundled/" + frontend + ".html?ws=" + ws };
    }));
  }

  client(path: string, socket: Peer): Handler {
    if (path === "/rpc/" + this.controlToken) return rpcClient(socket, peer => this.frontend(path, peer, true));
    const session = this.frontend(path, { close: () => socket.close(), send: (packet, encoded) => socket.send(encoded ?? encodePacket(packet)) }, false);
    return {
      closed: () => session.closed(),
      message: text => {
        try { session.message(parseRequest(text)); }
        catch { socket.send(encodePacket({ id: null, error: { code: RPC_ERROR.PARSE, message: "Invalid request" } })); }
      },
    };
  }

  private frontend(path: string, socket: InspectorPeer, control: boolean): InspectorSession {
    const c: Frontend = { follows: false, owner: "client-" + ++this.sequence, socket, page: path === "/page", runtime: false, control, startup: [], discover: false,
      chrome: false, node: false, chromeWait: false, nodeWait: false, sessions: new Map(), sheets: new Set() };
    this.clients.add(c);
    return {
      message: request => this.dispatch(c, request),
      closed: () => {
        this.clients.delete(c);
        this.policies.delete(c.owner);
        this.settings = this.settings.filter(s => s.client !== c);
        for (const [key, r] of this.pending) if (r.client === c) {
          this.finish(key, undefined, { code: RPC_ERROR.UNAVAILABLE, message: "Client disconnected" });
        }
        for (const wake of this.updates) wake();
        for (const t of this.targets.values()) this.control(t, c, undefined, "disconnect");
        // What the control owner looks at ends with the last control client: nobody hears of it, and it costs a tree for each scene.
        if (control && ![...this.clients].some(o => o.control)) for (const t of this.targets.values()) {
          for (const domain of ["DOM", "Overlay"]) this.command(t, "control", domain + ".disable");
        }
        for (const [key, a] of c.sessions) this.control(a.target, c, key, "disconnect");
        for (const a of c.sessions.values()) this.releaseOrphan(a.target);
      },
    };
  }

  private send(c: Frontend, packet: object, session?: string): void {
    if (session === undefined) return c.socket.send(packet);
    if (c.sessions.get(session)?.node) {
      return c.socket.send({ method: "NodeWorker.receivedMessageFromWorker", params: { sessionId: session, message: encodePacket(packet) } });
    }
    c.socket.send({ ...packet, sessionId: session });
  }

  private created(c: Frontend, t: Target, session?: string): void {
    this.send(c, { method: "Runtime.executionContextCreated", params: { context: {
      id: t.id, origin: this.url, name: t.thread === 0 ? "main" : "worker " + t.thread,
      uniqueId: "lith-" + t.id, auxData: { isDefault: true, type: "default", frameId: "root" },
    } } }, session);
  }

  private attach(c: Frontend, t: Target, node: boolean): string {
    for (const [key, a] of c.sessions) if (a.target === t && a.node === node) return key;
    const sessionId = "session-" + ++this.sequence;
    c.sessions.set(sessionId, { target: t, node, runtime: false, waits: node ? c.nodeWait : c.chromeWait });
    const info = this.workerInfo(t);
    if (node) this.send(c, { method: "NodeWorker.attachedToWorker", params: { sessionId,
      workerInfo: { workerId: String(t.thread), type: "worker", title: info.title, url: this.url }, waitingForDebugger: t.waiting } });
    else this.send(c, { method: "Target.attachedToTarget", params: { sessionId, targetInfo: info, waitingForDebugger: t.waiting } });
    return sessionId;
  }

  private detach(c: Frontend, sessionId: string): void {
    const a = c.sessions.get(sessionId);
    if (!a) return;
    for (const [key, r] of this.pending) if (r.client === c && r.session === sessionId) {
      this.finish(key, undefined, { code: RPC_ERROR.UNAVAILABLE, message: "Session detached" });
    }
    if (this.targets.has(a.target.thread)) this.control(a.target, c, sessionId, "disconnect");
    c.sessions.delete(sessionId);
    this.send(c, { method: a.node ? "NodeWorker.detachedFromWorker" : "Target.detachedFromTarget", params: { sessionId } });
    this.releaseOrphan(a.target);
  }

  private releaseOrphan(t: Target): void {
    if (!t.waiting || t.thread === 0 || !this.targets.has(t.thread)) return;
    for (const c of this.clients) for (const a of c.sessions.values()) if (a.target === t && a.waits) return;
    this.run(t);
  }

  private run(t: Target): void {
    if (!t.waiting) return;
    t.waiting = false;
    this.hot.set(t.id, false);
    t.peer.send({ version: 1, type: "dev.run" });
  }

  private control(t: Target, c: Frontend, session: string | undefined, method: string): void {
    this.command(t, session ?? c.owner, method);
  }

  private command(t: Target, owner: string, method: string, params: object = {}, id = 0, evaluation?: object): void {
    t.peer.send({ version: 1, type: "dev.command", id, owner, context: t.id, method, params, evaluation });
  }

  private receive(t: Target, frame: Record<string, unknown>): void {
    const packet = frame as { type: string; method?: string; id?: number; owner: string | null | string[];
      params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };
    if (packet.type === "dev.stream" || packet.type === "dev.reply") {
      if (!Number.isSafeInteger(packet.id)) throw new Error("invalid reply id");
      const route = this.pending.get(packet.id!);
      if (!route) return;
      const { client, session } = route;
      if (route.target !== t || packet.owner !== route.owner) throw new Error("invalid reply owner");
      if (packet.type === "dev.stream") {
        if (!client) throw new Error("unexpected stream for recorder");
        if (!route.stream) route.stream = new SnapshotStream();
        route.stream.accept(frame, (method, params) => this.send(client, { method, params }, session));
        if (this.pending.get(packet.id!) === route) {
          clearTimeout(route.timer);
          route.timer = this.expiry(packet.id!, route.method, SILENCE_MS);
        }
        return;
      }
      if ((route.stream && !route.stream.finished) || (packet.result === undefined) === (packet.error === undefined))
        throw new Error("invalid reply");
      let error = packet.error;
      if (error && !TARGET_ERRORS.includes(error.code)) {
        error = { ...error, code: RPC_ERROR.INTERNAL, data: { code: error.code, data: error.data } };
      }
      return this.finish(packet.id!, packet.result, error);
    }
    if (packet.type === "dev.lost") {
      // The target fell behind the client, or a buffer of it was full: said where the client reads warnings.
      const { count, what } = frame as { count: number; what: string };
      return this.receive(t, { type: "dev.event", owner: packet.owner, method: "Log.entryAdded",
        params: { entry: { source: "other", level: "warning", text: `${count} ${what} lost`, timestamp: Date.now() } } });
    }
    if (packet.type !== "dev.event" || typeof packet.method !== "string") throw new Error("invalid event");
    if (packet.method === "Lith.osMeasured") {
      const { id, result } = packet.params as { id: number; result: unknown };
      return this.receive(t, { type: "dev.reply", owner: packet.owner, id, result });
    }
    if (packet.method === "evalArena") {
      t.arena = packet.params as EvalArena;
      return;
    }
    if (packet.method === "Runtime.consoleAPICalled" && packet.owner === "logs") {
      const log = packet.params as { type: string; args: { value?: unknown; description?: string }[] };
      this.log(log.type, log.args.map(arg => String(arg.value ?? arg.description ?? arg.value)).join(" "), t.thread);
      this.command(t, "logs", "Runtime.releaseObjectGroup", { objectGroup: "console" });
      return;
    }
    if (packet.method === "Log.entryAdded" && packet.owner === "logs") {
      const { entry } = packet.params as { entry: { level: string; text: string } };
      this.log(entry.level, entry.text, t.thread);
      return;
    }
    if (packet.method === "Runtime.exceptionThrown" && packet.owner === "logs") {
      const { exception } = (packet.params as { exceptionDetails: { exception: { value?: unknown; description?: string } } }).exceptionDetails;
      this.thrown++;
      this.log("error", "Uncaught " + String(exception.description ?? exception.value), t.thread);
      return;
    }
    const owners = Array.isArray(packet.owner) ? packet.owner : [packet.owner];
    for (const owner of owners) {
      if (owner !== null && typeof owner !== "string") throw new Error("invalid event owner");
    }
    // A pause is decided first: the hit-count filter may swallow it or trim its hitBreakpoints. The event
    // is then encoded before anything else changes, so an unserializable event (a bigint) throws without
    // mutating the target or the hit counts and without broadcasting.
    let counted: [string, number][] | undefined;
    if (packet.method === "Debugger.paused") {
      const snapshot = packet.params as Pause;
      // The runtime has already evaluated the condition. Count matching stops
      // across all current and future isolates in this worktree.
      if (snapshot.hitBreakpoints?.length && snapshot.reason === "other") {
        counted = [];
        const visible = snapshot.hitBreakpoints.filter(key => {
          const hit = this.policies.get("control")?.breakpoints.get(key)?.params?.hit;
          if (!hit) return true;
          const count = (this.hits.get(key) ?? 0) + 1;
          counted!.push([key, count]);
          return count === hit;
        });
        if (!visible.length) {
          for (const [key, count] of counted) this.hits.set(key, count);
          t.skipResume = true;
          delete t.arena;
          this.command(t, "control", "Debugger.resume");
          return;
        }
        snapshot.hitBreakpoints = visible;
      }
    }
    const event = { method: packet.method, params: packet.params };
    const encoded = encodePacket(event);
    if (packet.method === "CSS.styleSheetAdded") {
      const { styleSheetId } = (packet.params as { header: { styleSheetId: string } }).header;
      for (const c of this.clients) if (c.owner === packet.owner) c.sheets.add(styleSheetId);
    }
    if (packet.method === "Debugger.paused") {
      for (const [key, count] of counted ?? []) this.hits.set(key, count);
      t.snapshot = packet.params as Pause;
      t.paused = true;
      if (!this.targets.get(this.focus)?.paused) this.focus = t.thread;
      this.hot.set(t.id, true);
      for (const wake of this.updates) wake();
      if (t.thread !== 0) {
        for (const client of this.clients) {
          if (this.policies.get(client.owner)?.enabled && ![...client.sessions.values()].some(a => a.target === t)) this.attach(client, t, false);
        }
      }
    }
    if (packet.method === "Debugger.resumed") {
      if (t.skipResume) { delete t.skipResume; return; }
      t.paused = false;
      delete t.arena;
      delete t.snapshot;
      this.hot.set(t.id, false);
    }
    for (const owner of owners) {
      for (const client of this.clients) {
        if ((owner === null && (client.control ? this.focus === t.thread : t.thread === 0)) || owner === client.owner || (client.control && owner === "control")) client.socket.send(event, encoded);
        for (const [key, a] of client.sessions) {
          if (a.target === t && (owner === null || owner === key)) this.send(client, event, key);
        }
      }
    }
  }

  /** `req` took effect: what it sets or ends is what the next program begins with. */
  private keep(client: Frontend, req: CdpRequest): void {
    const [domain = "", action] = req.method.split(".");
    this.settings = this.settings.filter(s => s.client !== client || (s.req.method !== req.method && (action !== "disable" || s.domain !== domain)));
    // The latest request goes last: a later one may depend on it
    if (lasting(req.method)) this.settings.push({ client, domain, req });
  }

  private finish(ticket: number, result: unknown, error?: RpcFailure): void {
    const route = this.pending.get(ticket);
    if (!route) return;
    this.pending.delete(ticket);
    clearTimeout(route.timer);
    // Keep binary fields intact until the socket boundary.
    if (route.kind === "query") return route.finish(result, error);
    const { client, id, session } = route;
    if (!this.clients.has(client)) return;
    if (!error) route.accepted?.();
    try { this.send(client, { id, result, error }, session); }
    catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.send(client, { id, error: { code: RPC_ERROR.INTERNAL, message } }, session);
    }
  }

  private expiry(ticket: number, method: string, timeoutMs: number): ReturnType<typeof setTimeout> | undefined {
    if (timeoutMs > 0x7fffffff) return undefined; // More than a timer can count, Infinity included.
    return setTimeout(() => this.finish(ticket, undefined,
      { code: RPC_ERROR.UNAVAILABLE, message: method + " timed out" }), timeoutMs);
  }

  private request(route: Route, method: string, params: object, timeoutMs = deadlineMs(method, params), evaluation?: object): void {
    const { client, session, target, owner } = route;
    if ((client && !this.clients.has(client)) || this.targets.get(target.thread) !== target ||
        (session !== undefined && client?.sessions.get(session)?.target !== target)) {
      if (route.kind === "query") route.finish(undefined, { code: RPC_ERROR.UNAVAILABLE, message: "Target disconnected" });
      return;
    }
    const ticket = ++this.sequence;
    this.pending.set(ticket, { ...route, method, timer: this.expiry(ticket, method, timeoutMs) });
    try { this.command(target, owner, method, params, ticket, evaluation); }
    catch (e) {
      this.finish(ticket, undefined, { code: RPC_ERROR.INTERNAL, message: e instanceof Error ? e.message : String(e) });
    }
  }

  private query(client: Frontend | undefined, target: Target, session?: string, timeoutMs?: number): Query {
    const owner = session ?? (!client || client.control ? "control" : client.owner);
    return (method, params) => new Promise<unknown>((resolve, reject) => {
      const begin = performance.now(), inFlight = this.pending.size;
      this.request({ kind: "query", owner, target, client, session,
        finish: (value, error) => {
          // A round trip that took long is a mark in the recording: where time goes is the first question about a thin one.
          const ms = performance.now() - begin;
          if (ms >= 100) this.recorder?.mark("slow rpc " + method + " " + Math.round(ms) + " ms, " + inFlight + " other in flight");
          if (error) reject(error); else resolve(value);
        } }, method, params, timeoutMs);
    });
  }

  private async ui(c: Frontend, target: Target, req: CdpRequest, session?: string): Promise<object> {
    const query = this.query(c, target, session);
    const paused = () => ({ state: "PAUSED", thread: target.thread, snapshot: target.snapshot, revision: this.status.revision });
    const ready = async (): Promise<void> => {
      while (!target.paused) {
        const status = await this.pollFrameStatus(query);
        target.frame = status.frame;
        if (status.cursor) target.cursor = status.cursor;
        if (target.drawnBy !== undefined && performance.now() >= target.drawnBy) delete target.expected;
        if (status.frame >= (target.expected ?? 1)) {
          delete target.expected;
          delete target.drawnBy;
          return;
        }
        await new Promise<void>(resolve => setTimeout(resolve, 10));
      }
    };
    await ready();
    if (target.paused) return paused();
    const recorder = req.method === "Lith.interact" ? this.recorder : undefined;
    // The previous interaction's frame is taken before this one changes the scene.
    await recorder?.before();
    const logged = this.logged, thrown = this.thrown;
    const step: { done?: Interaction } = {};
    const reply = await target.elements.handle(query, req.method, req.params ?? {}, step);
    if (req.method === "Lith.getTree" && target.cursor) return { ...reply, cursor: target.cursor };
    if (req.method !== "Lith.interact") return reply;
    target.expected = (reply as { frame: number }).frame;
    delete target.drawnBy;
    try { await ready(); }
    finally {
      // Also the interaction that ended the app: its step says so.
      if (recorder && step.done && !target.paused) recorder.step({ ...step.done, logged: () => this.logged - logged, exceptions: () => this.thrown - thrown });
    }
    return target.paused ? paused() : { ...reply, revision: this.status.revision };
  }

  private dispatch(c: Frontend, req: CdpRequest, nested?: string): void {
    const { id, method } = req;
    const p = req.params ?? {};
    const session = nested ?? req.sessionId;
    const a = session === undefined ? undefined : c.sessions.get(session);
    const fail = (message: string, code: number = RPC_ERROR.INVALID_PARAMS): void => this.send(c, { id, error: { code, message } }, session);
    if (session !== undefined && (!a || a.node !== (nested !== undefined))) return fail("Invalid session");
    const thread = c.control ? req.isolate ?? this.focus : 0;
    const target = a?.target ?? this.targets.get(thread);
    // After an error only the next save starts a program again: say why there is none.
    const down = this.status.state === "error";
    const missing = down && this.status.diagnostic || "Target unavailable";
    const answer = (promise: Promise<object>): void => {
      void (async () => {
        try {
          const result = await promise;
          if (this.clients.has(c)) this.send(c, { id, result }, session);
        } catch (cause) {
          const error = cause as RpcFailure;
          if (this.clients.has(c)) fail(error.message, error.code ?? RPC_ERROR.INTERNAL);
        }
      })();
    };
    let result: object = {};
    switch (method) {
      case "Lith.awaitRevision":
      case "Lith.check": {
        if (!c.control) return fail("Worktree control only", RPC_ERROR.REFUSED);
        const revision = p.revision ?? this.status.revision;
        if (!Number.isSafeInteger(revision) || revision < 0) return fail("Invalid revision");
        // A round begun after a check read every edit saved before it
        let fresh = false;
        const onStatus = (): void => {
          if (this.status.state === "building") fresh = true;
          wake();
        };
        const wake = (): void => {
          const paused = this.targets.get(req.isolate ?? this.focus);
          const stopped = method !== "Lith.check" && paused?.paused;
          if (this.clients.has(c) && !stopped && (this.status.revision < revision || this.status.state === "building" ||
              method === "Lith.check" && !fresh && this.sourcesCurrent?.() === false)) return;
          this.updates.delete(onStatus);
          if (this.clients.has(c)) this.send(c, { id, result: stopped ?
            { state: "PAUSED", revision: this.status.revision, thread: paused.thread, snapshot: paused.snapshot } :
            method === "Lith.check" ? { ...this.status, checked: this.checked?.(), inputs: this.inputs?.() } : this.status });
        };
        this.updates.add(onStatus);
        this.follow(c);
        return wake();
      }
      case "Lith.getLogs": {
        if (!c.control) return fail("Worktree control only", RPC_ERROR.REFUSED);
        const since = p.sinceRevision ?? 0;
        if (!Number.isSafeInteger(since) || since < 0) return fail("Invalid revision");
        result = { logs: this.records.filter(r => r.revision >= since && (!p.level || p.level === r.level)
          && (req.isolate === undefined || r.thread === req.isolate)) };
        break;
      }
      case "Lith.recordStart":
      case "Lith.recordStop":
      case "Lith.recordDump":
      case "Lith.recordTape": {
        if (!c.control) return fail("Worktree control only", RPC_ERROR.REFUSED);
        const recorder = this.recorder;
        if (!recorder) return fail("The flight recorder is not available", RPC_ERROR.UNAVAILABLE);
        const rp = p as { fps?: number; last?: number; recId?: string };
        try {
          if (method === "Lith.recordStart") result = recorder.start(rp.fps);
          else if (method === "Lith.recordTape") result = recorder.tape(rp.recId ?? "");
          else return answer(method === "Lith.recordStop" ? recorder.stop(rp.recId) : recorder.dump(rp.last));
        } catch (e) { return fail(String((e as Error).message ?? e), RPC_ERROR.SERVER); }
        break;
      }
      case "Lith.reload":
        if (!c.control || !this.reload) return fail("Reload unavailable", RPC_ERROR.UNAVAILABLE);
        result = { revision: this.status.revision + 1 };
        this.reload(p.hard === true);
        break;
      case "Lith.getBreakpoints":
      case "Lith.clearBreakpoints": {
        if (!c.control) return fail("Worktree control only", RPC_ERROR.REFUSED);
        const policy = this.policies.get("control");
        if (method === "Lith.clearBreakpoints" && policy) {
          for (const breakpointId of policy.breakpoints.keys())
            for (const t of this.targets.values()) this.command(t, "control", "Debugger.removeBreakpoint", { breakpointId });
          policy.breakpoints.clear();
          this.hits.clear();
        }
        result = { breakpoints: policy ? [...policy.breakpoints.values()].map(b => b.params) : [],
          state: policy?.pause?.params?.state ?? "none" };
        break;
      }
      case "Lith.setHitBreakpoint":
        if (!c.control || !Number.isSafeInteger(p.hit) || !(p.hit! > 0)) return fail("Invalid hit count");
        return this.dispatch(c, { ...req, method: "Debugger.setBreakpointByUrl" }, nested);
      case "Lith.getStack":
      case "Lith.getLocals":
        if (!target?.snapshot) return fail("Not paused", RPC_ERROR.STATE);
        if (method === "Lith.getLocals") return answer(locals(this.query(c, target, session), target.snapshot, p));
        result = target.snapshot;
        break;
      case "Lith.getTree":
      case "Lith.lintLayout":
      case "Lith.interact":
      case "Page.captureScreenshot":
        if (!target) return fail(missing, RPC_ERROR.UNAVAILABLE);
        return answer(this.ui(c, target, req, session));
      case "Lith.getIsolates": {
        const summary = (t: Target) => ({
          thread: t.thread, name: t.name, url: t.url, state: t.paused ? "paused" : t.waiting ? "waiting" : "running",
          location: t.snapshot?.callFrames?.[0]?.location,
        });
        const targets = [...this.targets.values()];
        if (p.heap) return answer(Promise.all(targets.map(async t => {
          const heap = await this.query(c, t, session)("Runtime.getHeapUsage", {}) as { usedSize: number };
          return { ...summary(t), heapBytes: heap.usedSize };
        })).then(isolates => ({ activeIsolate: this.focus, isolates })));
        result = { activeIsolate: this.focus, isolates: targets.map(summary) };
        break;
      }
      case "Lith.selectIsolate":
        if (!c.control || !target) return fail("Unknown isolate");
        this.focus = target.thread;
        result = { activeIsolate: this.focus };
        break;
      case "Lith.frameStatus":
        if (!target) return fail(missing, RPC_ERROR.UNAVAILABLE);
        return answer(this.pollFrameStatus(this.query(c, target, session)));
      case "Lith.getStatus": {
        // The pointer a screenshot would show. A target without a UI answers nothing; the status stays whole.
        const none = { x: -1, y: -1, source: "none", shape: "arrow", pressed: false };
        if (!target) { result = { ...this.status, cursor: none }; break; }
        const ask = this.pollFrameStatus(this.query(c, target, session, 1000));
        return answer(ask.then(s => ({ ...this.status, cursor: s.cursor ?? none }), () => ({ ...this.status, cursor: none })));
      }
      case "Browser.getVersion":
        result = { protocolVersion, product, revision: "0", userAgent: product, jsVersion: "Lith" };
        break;
      case "Page.enable": break;
      case "Page.getResourceTree":
        result = { frameTree: { frame: { id: "root", loaderId: String(target?.id ?? 0), url: this.url,
          domainAndRegistry: "", securityOrigin: "file://", mimeType: "text/typescript", secureContextType: "Secure",
          crossOriginIsolatedContextType: "NotIsolated", gatedAPIFeatures: [] }, resources: [] } };
        break;
      case "Runtime.enable":
      case "Runtime.disable": {
        const owner = a ?? c;
        const enable = method === "Runtime.enable";
        if (target && enable && !owner.runtime) this.created(c, target, session);
        owner.runtime = enable;
        if (target) this.control(target, c, session, method);
        break;
      }
      case "Runtime.runIfWaitingForDebugger":
        if (target) this.run(target);
        else this.waitMain = false;
        break;
      case "Target.getTargets": result = { targetInfos: this.infos() }; break;
      case "Target.getTargetInfo": {
        const key = p.targetId ?? (a ? this.workerInfo(a.target).targetId : c.page ? "page" : "node");
        const targetInfo = this.infos().find(v => v.targetId === key);
        if (!targetInfo) return fail("Unknown target");
        result = { targetInfo };
        break;
      }
      case "Target.setDiscoverTargets":
        c.discover = p.discover === true;
        if (c.discover) for (const targetInfo of this.infos()) this.send(c, { method: "Target.targetCreated", params: { targetInfo } });
        break;
      case "Target.attachToTarget": {
        const t = [...this.targets.values()].find(v => v.thread !== 0 && this.workerInfo(v).targetId === p.targetId);
        if (!t || p.flatten !== true) return fail("Expected a worker and flatten:true");
        result = { sessionId: this.attach(c, t, false) };
        break;
      }
      case "Target.setAutoAttach":
      case "NodeWorker.enable":
      case "NodeWorker.disable": {
        const node = method !== "Target.setAutoAttach";
        const enable = node ? method === "NodeWorker.enable" : p.autoAttach === true;
        const wait = p.waitForDebuggerOnStart === true;
        if (node) { c.node = enable; c.nodeWait = enable && wait; }
        else {
          if (enable && !p.flatten) return fail("Expected flatten:true");
          c.chrome = enable;
          c.chromeWait = enable && wait;
        }
        if (enable) {
          for (const t of this.targets.values()) if (t.thread !== 0) this.attach(c, t, node);
        } else {
          for (const [key, attachment] of c.sessions) if (attachment.node === node) this.detach(c, key);
        }
        break;
      }
      case "Target.detachFromTarget":
      case "NodeWorker.detach":
        if (!p.sessionId || !c.sessions.has(p.sessionId)) return fail("Unknown session");
        this.detach(c, p.sessionId);
        break;
      case "NodeWorker.sendMessageToWorker":
        if (session || !p.sessionId || !c.sessions.get(p.sessionId)?.node || !p.message) return fail("Invalid worker message");
        this.dispatch(c, parseRequest(p.message), p.sessionId);
        break;
      default: {
        // OS commands use the same direct wire route for control and CDP clients.
        if (!targetCommand(method)) return fail("Method not found: " + method, RPC_ERROR.UNKNOWN_METHOD);
        // The WebSocket is advertised before compilation finishes. IDEs
        // pipeline enable and breakpoint requests without waiting for a
        // context. Keep request ids until the owner can resolve real sites.
        // A control breakpoint can promote the running hot image. The first
        // enable only records the policy. The actual breakpoint is replayed
        // against the new image before dev.run, including its original id.
        if (!this.inspect && c.control && thread === 0 && !session && this.upgrade) {
          if (method === "Debugger.enable") {
            if (!this.policies.has("control")) this.policies.set("control", { enabled: true, breakpoints: new Map() });
            break;
          }
          if (method === "Debugger.setBreakpointByUrl" || method === "Debugger.setPauseOnExceptions") {
            if (c.startup.length >= 256) return fail("Debugger startup queue full", RPC_ERROR.SERVER);
            // It may have to fetch the inspected runtime. Requests that come meanwhile wait for the same upgrade, in their order
            const upgrading = this.upgrading ??= this.upgrade().finally(() => { this.upgrading = undefined; });
            void upgrading.then(() => {
              this.follow(c);
              c.startup.push(req);
            }, (e: unknown) => { fail(String(e), RPC_ERROR.UNAVAILABLE); });
            return;
          }
        }
        // A command of `lith inspect` waits for its answer; an IDE keeps its connection and gets it from the next program.
        if (!target && !(c.control && down) && thread === 0 && this.inspect && session === undefined && (method.startsWith("Debugger.") || lasting(method))) {
          if (c.startup.length >= 256) return fail("Debugger startup queue full", RPC_ERROR.SERVER);
          c.startup.push(req);
          if (c.control) this.follow(c);
          return;
        }
        // DevTools asks for the document when it connects and never again after an error. An empty one it replaces on
        // DOM.documentUpdated, which comes with the first scene.
        if (method === "DOM.getDocument" && c.page) {
          const none = { root: { nodeId: 1, backendNodeId: 0, nodeType: 9, nodeName: "#document", localName: "", nodeValue: "", childNodeCount: 0 } };
          if (!target) { result = none; break; }
          return answer(this.query(c, target, session)(method, p).then(r => r as object, () => none));
        }
        if (!target) return fail(missing, RPC_ERROR.SERVER);
        const owner = session ?? (c.control ? "control" : c.owner);
        const accepted = session || c.control ? undefined : () => this.keep(c, req);
        if (method === "Debugger.setBreakpointByUrl" && p.urlRegex !== undefined && p.url === undefined) {
          try { p.url = this.urlOf(p.urlRegex); } catch { return fail("Invalid urlRegex"); }
        }
        if (!session && ["Debugger.enable", "Debugger.disable", "Debugger.setBreakpointByUrl",
            "Debugger.removeBreakpoint", "Debugger.setPauseOnExceptions"].includes(method)) {
          let policy = this.policies.get(owner);
          if (!policy) {
            policy = { enabled: false, breakpoints: new Map() };
            this.policies.set(owner, policy);
          }
          if (method === "Debugger.enable") policy.enabled = true;
          if (method === "Debugger.disable") {
            this.policies.delete(owner);
            if (c.control) this.hits.clear();
          }
          if (method === "Debugger.setPauseOnExceptions") {
            if (!["none", "caught", "uncaught", "all"].includes(p.state ?? "")) return fail("Invalid state");
            policy.pause = req;
          }
          if (method === "Debugger.setBreakpointByUrl") {
            if (typeof p.url !== "string" || !Number.isSafeInteger(p.lineNumber) || p.lineNumber! < 0 ||
                (p.columnNumber !== undefined && (!Number.isSafeInteger(p.columnNumber) || p.columnNumber < 0))) return fail("Invalid breakpoint");
            const breakpointId = encodePacket({ url: p.urlRegex === undefined ? p.url : undefined, urlRegex: p.urlRegex, lineNumber: p.lineNumber, columnNumber: p.columnNumber, condition: p.condition, hit: p.hit });
            p.breakpointId = breakpointId;
            policy.breakpoints.set(breakpointId, req);
          }
          if (method === "Debugger.removeBreakpoint" && p.breakpointId) {
            policy.breakpoints.delete(p.breakpointId);
            if (c.control) this.hits.delete(p.breakpointId);
          }
          for (const t of this.targets.values()) if (t !== target) this.command(t, owner, method, p);
        }
        let evaluation: object | undefined;
        if (target.arena && (method === "Debugger.evaluateOnCallFrame" || method === "Runtime.evaluate") &&
            p.throwOnSideEffect === false && p.expression) {
          try { evaluation = this.compileEval?.(target.arena, p.expression); }
          catch (e) { return fail(String(e), RPC_ERROR.SERVER); }
          if (evaluation) delete target.arena;
        }
        this.request({ kind: "wire", owner, target, client: c, session, id, accepted }, method, p, undefined, evaluation);
        return;
      }
    }
    this.send(c, { id, result }, session);
  }

  child(peer: DevPeer) {
    const previous = this.channel;
    let target: Target | undefined;
    let inbox: HotInbox | undefined;
    let exited = false;
    let ended = false;
    const closed = (): void => {
      ended = true;
      inbox?.end();
      if (target && this.targets.get(target.thread) === target) this.remove(target);
    };
    return {
      closed,
      message: (frame: Record<string, unknown>): void => {
        this.arrivedAt = Date.now();
        if (ended || frame["version"] !== 1) throw new Error("invalid dev version");
        const type = frame["type"];
        if (target || inbox) {
          if (type === "dev.close") { closed(); return; }
          if (exited || type === "dev.hello") throw new Error("unexpected dev message");
          if (type === "dev.exit") {
            const code = frame["code"];
            if (typeof code !== "number" || !Number.isInteger(code) || code < -2147483648 || code > 2147483647)
              throw new Error("invalid exit status");
            exited = true;
            return;
          }
          if (inbox) inbox.push(frame);
          // Everything before it was read here; the program waits for that before it ends.
          else if (type === "dev.sync") peer.send({ version: 1, type: "dev.synced" });
          else this.receive(target!, frame);
          return;
        }
        const epoch = frame["hotEpoch"];
        if (type !== "dev.hello" || !((typeof epoch === "number" && Number.isSafeInteger(epoch) && epoch >= 0) ||
            (typeof epoch === "bigint" && epoch >= 0n))) throw new Error("invalid dev hello");
        if (frame["role"] === "hot") {
          if (previous !== this.channel) throw new Error("stale hot connection");
          const next = previous.peer ? new HotInbox() : previous;
          inbox = next;
          next.peer = peer;
          next.push(frame);
          if (next !== previous) void previous.replace(next, () => { this.channel = next; },
            error => this.log("warn", "hot reconnect refused: " + (error instanceof Error ? error.message : String(error))));
          return;
        }
        const thread = frame["thread"];
        if (frame["role"] !== "isolate" || typeof thread !== "number" || !Number.isInteger(thread) ||
            thread < 0 || thread > 0xffffffff || typeof frame["name"] !== "string" ||
            typeof frame["url"] !== "string" || this.targets.has(thread)) throw new Error("invalid isolate");
        peer.send({ version: 1, type: "dev.ready" });
        if (thread === 0) this.recorder?.mark("target-start");
        const wait = thread === 0 ? this.waitMain : [...this.clients].some(c => c.nodeWait || c.chromeWait);
        target = { thread, name: frame["name"], url: frame["url"] || this.url, paused: false, elements: new Elements(), id: ++this.sequence, peer, waiting: wait };
        this.targets.set(thread, target);
        if (this.captureLogs) for (const domain of ["Runtime", "Log"]) this.command(target, "logs", domain + ".enable");
        for (const image of this.images) this.image(target, image);
        if (wait) this.hot.set(target.id, true);
        if (thread === 0) for (const { client, req } of this.settings) this.command(target, client.owner, req.method, req.params);
        for (const [owner, policy] of this.policies) {
          if (policy.enabled) this.command(target, owner, "Debugger.enable");
          if (policy.pause) this.command(target, owner, policy.pause.method, policy.pause.params);
          for (const req of policy.breakpoints.values()) this.command(target, owner, req.method, req.params);
        }
        for (const c of this.clients) {
          if (thread === 0) {
            if (c.runtime) {
              this.created(c, target);
              this.control(target, c, undefined, "Runtime.enable");
            }
            const queued = c.startup;
            c.startup = [];
            for (const req of queued) this.dispatch(c, req);
          } else {
            if (c.discover) this.send(c, { method: "Target.targetCreated", params: { targetInfo: this.workerInfo(target) } });
            if (c.chrome) this.attach(c, target, false);
            if (c.node) this.attach(c, target, true);
          }
        }
        if (!wait) peer.send({ version: 1, type: "dev.run" });
      },
    };
  }

  private remove(t: Target): void {
    if (t.thread === 0) this.recorder?.mark("target-exit");
    this.targets.delete(t.thread);
    if (this.targets.size === 0) for (const done of this.emptied.splice(0)) done();
    if (this.focus === t.thread) this.focus = 0;
    for (const [ticket, route] of this.pending) {
      if (route.target !== t) continue;
      this.finish(ticket, undefined, { code: RPC_ERROR.SERVER, message: "Target exited" });
    }
    this.hot.set(t.id, false);
    for (const c of this.clients) {
      if (t.thread === 0) {
        // DevTools would keep showing the old source under the same name.
        for (const styleSheetId of c.sheets) this.send(c, { method: "CSS.styleSheetRemoved", params: { styleSheetId } });
        c.sheets.clear();
        // Whoever heard of the pause must not believe that the new process is still stopped.
        if (t.paused && (!c.control || this.focus === 0)) this.send(c, { method: "Debugger.resumed", params: {} });
        if (c.runtime) this.send(c, { method: "Runtime.executionContextsCleared", params: {} });
      } else {
        for (const [key, a] of c.sessions) if (a.target === t) this.detach(c, key);
        if (c.discover) this.send(c, { method: "Target.targetDestroyed", params: { targetId: this.workerInfo(t).targetId } });
      }
    }
  }

  restart(): void {
    this.waitMain = false;
    this.channel.close();
    this.channel = new HotInbox();
    for (const t of this.targets.values()) {
      this.remove(t);
      t.peer.close();
    }
  }

  /** Call when the program's process has ended and before [`close`]. Its exit and the last records of its connections are seen in no fixed order, and
   * closing first answers a request whose reply is still on the way with "Target exited". Resolves when every isolate's connection has ended. */
  ended(): Promise<void> {
    if (this.targets.size === 0) return Promise.resolve();
    return new Promise(resolve => {
      // A connection that outlives its process must not hold up the exit.
      const limit = setTimeout(resolve, 5000);
      this.emptied.push(() => { clearTimeout(limit); resolve(); });
    });
  }

  async close(): Promise<void> {
    if (this.beat !== undefined) clearInterval(this.beat);
    if (this.watchdog !== undefined) clearInterval(this.watchdog);
    this.restart();
    await this.recorder?.close();
    for (const c of this.clients) c.socket.close();
    await this.server!.close();
  }
}
