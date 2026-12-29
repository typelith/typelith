// The host-side flight recorder of `lith dev`. It lives in the gateway (never in the target), keeps its ring
// buffer and every frame under `<projectRoot>/.lith/records/<recId>/`, and asks the target only for light status and for
// a screenshot on demand. A target that panics, gets SIGSEGV or restarts loses nothing that was already recorded.
//
// Two sampling modes:
//   settled  after each discrete interaction wait until T1 is drained and every finite T0 animation is done (infinite
//            loops do not count, 1500 ms cap), then take one frame.
//   motion   `record start --fps 12`: a frame on every 1000/fps ms grid point, but only when the pixels changed; a still
//            interval writes nothing and is logged as `idle +Nms`.
import { sha256Bytes } from "../../hir/shared/hash.ts";
import { compactPng, pngSize } from "./png.ts";
import { JANK_US, tagStep, THRASH_WINDOW_MS, type Observation } from "./anomaly.ts";
import {
  addedText, emptyTrace, exportRecord, frameFile, isPointer, packets, scoreThrash, summarize, textFiles, writeSheets, writeText,
  type FrameRec, type Interaction, type RecordFs, type StepRec, type Summary, type Trace,
} from "./record-trace.ts";
import { RecordDisk, replaceLater } from "./record-disk.ts";

export const RING_MS = 30_000;
export const RING_STEPS = 200;
export const SETTLE_CAP_MS = 1500;
const SETTLE_POLL_MS = 20;
const SETTLE_QUIET_MS = 40;
/** A motion recording skips ticks while this much of it waits for the disk. */
const BEHIND_BYTES = 64 << 20;
/** A motion recording keeps uncompressed frames: past this much of them it takes no more, and `record stop` keeps what it has. */
export const MOTION_MAX_BYTES = 2 ** 31;

/** Key ids: a Unicode scalar for printable keys, 0x110000 + n for these (the same table as the target's `press`). */
const KEY_NAMES = ["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp", "Home", "End",
  "PageUp", "PageDown", "Shift", "Control", "Alt", "Meta", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"];
/** Routing flags the platform adds to the modifiers (Shift 1, Control 2, Alt 4, Meta 8): the edit core took the key; an IME is composing. */
export const KEY_PLATFORM = 0x100;
export const KEY_COMPOSING = 0x400;

export function keyName(id: number): string {
  return id >= 0x110000 ? (KEY_NAMES[id - 0x110000] ?? "Key" + (id - 0x110000)) : String.fromCodePoint(id);
}

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface ProbeStatus {
  /** Presented frames so far. */
  frame: number;
  /** The last scene commit T0 applied: it moves while T1 still has work. */
  seq: number;
  /** A finite animation, transition, exit or scroll inertia is running on T0 (infinite loops do not count). */
  motion: boolean;
  /** The slowest frame since the last status, in microseconds. */
  slowUs: number;
  ime?: { session: number; composing: boolean } | undefined;
  /** Pointer samples a person made since the last look, oldest first: [PointerPhase, x, y, age in ms]. */
  real?: number[][] | undefined;
  /** Key events a person made since the last look: [kind 20 down / 21 up, key id, modifiers | routing flags, age in ms]. */
  keys?: number[][] | undefined;
}

/** Wall-clock milliseconds around one capture: sent, handled by the target, how long the target waited for a presented frame, received. */
export interface ShotTiming { sent: number; handled: number; waited: number; done: number; arrived: number; received: number }
/** `small` is the PNG compressed: the ring and a recording store the same shot. */
export interface Shot { png: Uint8Array; small?: Uint8Array; hash?: string | undefined; timing?: ShotTiming | undefined }

/** A frame status read drains input and timing samples on the target. */
export async function pollFrameStatus(read: () => Promise<unknown>, recorder?: Recorder): Promise<ProbeStatus & { cursor?: object }> {
  const s = await read() as Partial<ProbeStatus> & { cursor?: object };
  const status = { ...s, frame: s.frame ?? 0, seq: s.seq ?? 0, motion: s.motion === true, slowUs: s.slowUs ?? 0 };
  recorder?.absorb(status);
  return status;
}

/** What the recorder needs from the current target. */
export interface Probe {
  status(): Promise<ProbeStatus>;
  /** A PNG of the presented scene, pointer icon included, with the target's digest of what it shows when it has one. */
  shot(): Promise<Shot>;
  /** Keys of the nodes that overflow their parent now (`ref>parent`), and whether the target of the click `after` moved away from it. */
  layout(after?: Interaction): Promise<{ overflow: string[]; shifted: boolean }>;
  /** The tree without references and boxes. */
  tree(): Promise<string>;
}

export interface StepInput extends Interaction {
  /** Console records and exceptions seen while the interaction ran. */
  logged: () => number;
  exceptions: () => number;
}

interface Pre { seq: number; overflow: string[] | undefined }

class Session {
  readonly dir: string;
  readonly trace: Trace;
  readonly t0: number;
  /** The frame most recently stored; a tick whose pixels hash the same is idle. */
  lastSha = "";
  idleFrom = -1;
  ring: boolean;
  fps: number | undefined;
  frameNo = 0;
  /** Bytes of frame files handed to the disk. */
  written = 0;
  stepNo = 0;
  /** How long the last sampling capture took, for the trace. */
  cost = 0;
  /** The pointer steps a burst that ends in the next one can reach back to, and the one before them. */
  pointer: StepRec[] = [];
  /** How much of the trace a recording has on disk; undefined after a failed write. */
  saved: { steps: number; frames: number; idles: number; marks: number } | undefined = { steps: 0, frames: 0, idles: 0, marks: 0 };
  /** A write of the text files waits for the disk: it takes what the trace holds when it starts. */
  due = false;
  constructor(dir: string, trace: Trace, t0: number, ring: boolean) {
    this.dir = dir; this.trace = trace; this.t0 = t0; this.ring = ring;
  }
}

/** The target hashes pixels in Rust; hashing a PNG here would cost far more in a natively compiled driver. */
function hash(shot: Shot): string { return shot.hash ?? sha256Bytes(shot.png); }

export class Recorder {
  private readonly fs: RecordFs;
  private readonly disk = new RecordDisk();
  private readonly clock: Clock;
  readonly root: string;
  private readonly wall: () => number;
  probe: () => Probe | undefined = () => undefined;
  private ring: Session;
  private active: Session | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private pre: Pre | undefined;
  /** The state the last settled step ended in: its scene commit and the overflow lint at that point. */
  private last: { seq: number; overflow: string[] } | undefined;
  private counter = 0;

  constructor(fs: RecordFs, clock: Clock, root: string, wall: () => number) {
    this.fs = fs;
    this.clock = clock;
    this.root = root;
    this.wall = wall;
    this.ring = this.openRing();
  }

  /** A fresh ring. What an earlier `lith dev` left stays as `ring-prev` (the only evidence of a crash). */
  private openRing(): Session {
    const dir = this.fs.join(this.root, "ring"), prev = this.fs.join(this.root, "ring-prev");
    this.fs.mkdirp(this.root);
    // Removal may be asynchronous: never delete a path this constructor is about to create again. An older ring is
    // renamed out of the way, and the leftover it replaces goes under a name nothing else uses.
    if (this.fs.exists(dir)) {
      if (this.fs.exists(prev)) {
        const trash = this.fs.join(this.root, "trash-" + this.wall());
        this.fs.rename(prev, trash);
        this.fs.remove(trash);
      }
      this.fs.rename(dir, prev);
    }
    this.fs.mkdirp(this.fs.join(dir, "frames"));
    const ring = new Session(dir, emptyTrace("ring", "settled", this.wall()), this.clock.now(), true);
    writeText(this.fs, dir, ring.trace);
    return ring;
  }

  get recording(): boolean { return this.active !== undefined; }

  private sessions(): Session[] { return this.active ? [this.ring, this.active] : [this.ring]; }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    this.waiting++;
    const run = this.queue.then(job, job).finally(() => { this.waiting--; });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Every capture queued so far has finished. */
  async drain(): Promise<void> {
    await this.queue;
  }

  /** Note something that happened to the target between interactions (a restart, a crash). */
  mark(note: string): void {
    if (note === "target-start" || note === "target-exit") {
      this.last = this.pre = undefined;
      this.epoch++;
      this.slowUs = 0;
      this.ended = note === "target-exit" ? this.clock.now() : undefined;
    }
    for (const s of this.sessions()) {
      s.trace.marks.push({ t: this.clock.now() - s.t0, note });
      this.persist(s);
    }
  }

  /** The recorder must never break a debug session: a full disk or a removed directory loses records, nothing else. */
  private persist(s: Session): void {
    const { later } = this.fs;
    if (!later) {
      const save = this.pending(s);
      try {
        if (save.whole) writeText(this.fs, s.dir, s.trace);
        else for (const { name, text } of addedText(save.added)) this.fs.append(this.fs.join(s.dir, name), text);
        s.saved = save.end;
      } catch { /* see above */ }
    } else if (!s.due) {
      s.due = true;
      this.disk.add(async () => {
        s.due = false;
        try {
          const save = this.pending(s);
          if (save.whole) for (const { name, text } of textFiles(s.trace)) await replaceLater(later, this.fs.join(s.dir, name), text);
          else for (const { name, text } of addedText(save.added)) await later.append(this.fs.join(s.dir, name), text);
          s.saved = save.end;
        } catch { /* see above */ }
      });
    }
  }

  /** What the text files of `s` lack. Until the caller has written it and sets `saved`, they count as damaged: the next write replaces them. */
  private pending(s: Session): { whole: boolean; added: Pick<Trace, "steps" | "frames" | "idles" | "marks">; end: NonNullable<Session["saved"]> } {
    // The ring is short and forgets its oldest steps; a recording only grows.
    if (s.ring) this.prune(s);
    const { steps, frames, idles, marks } = s.trace, saved = s.saved;
    s.saved = undefined;
    return {
      whole: s.ring || !saved,
      added: { steps: steps.slice(saved?.steps), frames: frames.slice(saved?.frames), idles: idles.slice(saved?.idles), marks: marks.slice(saved?.marks) },
      end: { steps: steps.length, frames: frames.length, idles: idles.length, marks: marks.length },
    };
  }

  /** When the target went, while there is none. */
  private ended: number | undefined;
  private epoch = 0;
  private slowUs = 0;

  /** The gateway delivers each destructive status read exactly once, including reads for other clients. */
  absorb(status: ProbeStatus): void {
    this.slowUs = Math.max(this.slowUs, status.slowUs);
    if (!status.keys?.length && !status.real?.length) return;
    const now = this.clock.now();
    for (const s of this.sessions()) {
      const t = now - s.t0;
      const steps: StepRec[] = [];
      for (const e of status.keys ?? []) {
        const kind = e[0]!, id = e[1]!, flags = e[2]!;
        steps.push({ n: 0, t: t - e[3]!, action: "key", name: keyName(id), params: { action: "realkey", kind, id, flags }, events: [{ kind, id, flags }], tags: [] });
      }
      for (const e of status.real ?? []) {
        const phase = e[0]!, x = e[1]!, y = e[2]!, kind = phase === 1 ? 17 : phase === 2 ? 16 : 18;
        steps.push({ n: 0, t: t - e[3]!, action: "real", x, y, params: { action: "real", phase, x, y }, events: [{ kind, x, y }], tags: [] });
      }
      for (const step of steps.sort((a, b) => a.t - b.t)) { step.n = ++s.stepNo; s.trace.steps.push(step); }
      this.persist(s);
    }
  }

  /** One low-rate look while nothing else asks: a person's mouse moves between interactions. */
  async beat(): Promise<void> {
    const probe = this.probe();
    if (!probe) return;
    try { await probe.status(); } catch { /* the target is busy or gone */ }
  }

  /** Called before an interaction is dispatched: remember the state it started from. */
  async before(): Promise<void> {
    await this.drain();
    const probe = this.probe();
    this.pre = undefined;
    const epoch = this.epoch;
    if (!probe) return;
    try {
      const status = await probe.status();
      // This destructive read closes the interval *before* dispatch. Retain
      // slow startup/idle frames without charging them to the next input.
      if (epoch !== this.epoch) return;
      if (this.slowUs > JANK_US) this.mark("slow frame before input: " + this.slowUs + " us");
      this.slowUs = 0;
      // The lint asks the target for every box: reuse the last result while the scene has not been committed again.
      const reuse = this.last && this.last.seq === status.seq && !status.motion;
      const overflow = reuse ? this.last!.overflow : (await probe.layout()).overflow;
      if (epoch === this.epoch) this.pre = { seq: status.seq, overflow };
    } catch { this.pre = undefined; }
  }

  /** An interaction finished its input/commit/present barrier. The frame it caused is taken in the background. */
  step(input: StepInput): void {
    const pre = this.pre;
    this.pre = undefined;
    const at = this.clock.now();
    void this.enqueue(() => this.settleAndCapture(input, pre, at)).catch(() => undefined);
  }

  private async settleAndCapture(input: StepInput, pre: Pre | undefined, at: number): Promise<void> {
    const probe = this.probe();
    let png: Shot | undefined;
    let status: ProbeStatus | undefined;
    const epoch = this.epoch;
    let overflow: string[] = [], shifted = false;
    if (probe) {
      try {
        // A motion recording must see the animation this interaction starts: waiting for it to end would hold the
        // single readback slot and starve the sampling ticks. Its frame is taken at once, without the overflow lint.
        const motion = this.active !== undefined && this.active.fps !== undefined;
        status = motion ? await probe.status() : await this.settle(probe);
        png = await probe.shot();
        if (motion) overflow = pre?.overflow ?? [];
        else ({ overflow, shifted } = await probe.layout(input));
      } catch { png = undefined; }
    }
    const sha = png ? hash(png) : undefined;
    const obs: Observation = {
      action: input.action,
      occluded: input.occluded === true,
      // No scene commit between the click and the settled frame, so T1 produced nothing. (Pixels are no judge: the pointer icon moves.)
      unchanged: !!pre && status !== undefined && !status.motion && pre.seq === status.seq,
      logged: input.logged(),
      exceptions: input.exceptions(),
      slowUs: this.slowUs,
      shifted,
      newOverflow: pre?.overflow ? overflow.filter(k => !pre.overflow!.includes(k)).length : 0,
    };
    const tags = tagStep(obs);
    for (const s of this.sessions()) this.addStep(s, input, tags, at, png, sha);
    if (epoch === this.epoch) {
      this.slowUs = 0;
      if (status && png) this.last = { seq: status.seq, overflow };
    }
  }

  /** T1 drained and every finite T0 animation finished, or the cap. */
  private async settle(probe: Probe): Promise<ProbeStatus> {
    const begin = this.clock.now();
    let status = await probe.status();
    let quietSince = this.clock.now(), seq = status.seq;
    for (;;) {
      const now = this.clock.now();
      if (status.seq !== seq || status.motion) { seq = status.seq; quietSince = now; }
      if (now - quietSince >= SETTLE_QUIET_MS && !status.motion) return status;
      if (now - begin >= SETTLE_CAP_MS) return status;
      await this.clock.sleep(SETTLE_POLL_MS);
      status = await probe.status();
    }
  }

  private addStep(s: Session, input: StepInput, tags: string[], at: number, png: Shot | undefined, sha: string | undefined): void {
    const t = at - s.t0;
    const n = ++s.stepNo;
    const step: StepRec = { n, t, action: input.action, ref: input.ref, role: input.role, name: input.name, x: input.x, y: input.y,
      slowUs: this.slowUs, hit: input.hit, occluded: input.occluded, params: input.params, events: input.events, tags: [...tags] };
    s.trace.steps.push(step);
    if (png && sha) {
      const label = input.action + (input.ref ? " -> " + input.ref : "");
      const prior = s.trace.frames[s.trace.frames.length - 1];
      if (s.fps !== undefined && prior && sha === s.lastSha && step.tags.length === 0) {
        // A motion recording never repeats a frame: the sampling tick already took these pixels, so the step names it.
        step.frame = prior.n;
        if (prior.action === "motion") prior.action = label;
        if (prior.step === undefined) prior.step = n;
      } else step.frame = this.addFrame(s, png, sha, label, step.tags, n, this.clock.now() - s.t0);
    }
    if (isPointer(step)) {
      s.pointer.push(step);
      while (s.pointer.length > 1 && step.t - s.pointer[1]!.t >= THRASH_WINDOW_MS) s.pointer.shift();
      scoreThrash(s.trace, s.pointer);
    }
    this.persist(s);
  }

  private addFrame(s: Session, shot: Shot, sha: string, action: string, tags: string[], step: number | undefined, t: number): number {
    this.closeIdle(s, t);
    const n = ++s.frameNo;
    const size = pngSize(shot.png);
    const file = frameFile(n, t, action, tags);
    // Frames at human pace (the ring, settled recordings) are compressed: 200 retina frames would be gigabytes. A motion
    // recording is written as it comes (12 per second leaves no time) and is short.
    const path = this.fs.join(s.dir, file), data = s.trace.mode === "settled" ? (shot.small ??= compactPng(shot.png)) : shot.png;
    const rec: FrameRec = { n, t, file, w: size.w, h: size.h, action, step, tags: [...tags], cost: s.cost };
    const { later } = this.fs;
    if (!later) this.fs.write(path, data);
    else {
      this.disk.add(() => later.write(path, data).catch(() => {
        // Without its file a frame is not one.
        const at = s.trace.frames.indexOf(rec);
        if (at >= 0) s.trace.frames.splice(at, 1);
        s.saved = undefined;
      }), data.length);
    }
    s.cost = 0;
    s.written += data.length;
    s.trace.frames.push(rec);
    s.lastSha = sha;
    return n;
  }

  private closeIdle(s: Session, t: number): void {
    if (s.idleFrom >= 0) {
      s.trace.idles.push({ t: s.idleFrom, ms: t - s.idleFrom });
      s.idleFrom = -1;
    }
  }

  /** The ring keeps 30 s and 200 steps. Frames of dropped steps leave the disk. */
  private prune(s: Session): void {
    const trace = s.trace;
    const horizon = this.clock.now() - s.t0 - RING_MS;
    while (trace.steps.length > RING_STEPS || (trace.steps.length > 0 && trace.steps[0]!.t < horizon)) {
      const dropped = trace.steps.shift()!;
      const at = trace.frames.findIndex(f => f.n === dropped.frame);
      if (at >= 0) {
        const path = this.fs.join(s.dir, trace.frames[at]!.file), { later } = this.fs;
        if (later) this.disk.add(() => later.remove(path).catch(() => undefined));
        else this.fs.remove(path);
        trace.frames.splice(at, 1);
      }
    }
    trace.idles = trace.idles.filter(i => i.t >= horizon);
    trace.marks = trace.marks.filter(m => m.t >= horizon);
  }

  // ───────── active recordings ─────────

  /** `record start`: `fps` given means motion mode, otherwise settled. */
  start(fps?: number): { recId: string; dir: string; mode: string } {
    if (this.active) throw Error("A recording is already running");
    if (fps !== undefined && !(fps > 0 && fps <= 60)) throw Error("Expected 0 < fps <= 60");
    const id = "rec-" + this.wall() + "-" + ++this.counter;
    const dir = this.fs.join(this.root, id);
    this.fs.mkdirp(this.fs.join(dir, "frames"));
    const mode = fps === undefined ? "settled" : "motion";
    const session = new Session(dir, emptyTrace(id, mode, this.wall(), fps), this.clock.now(), false);
    session.fps = fps;
    writeText(this.fs, dir, session.trace);
    this.active = session;
    if (fps !== undefined) void this.motion(session, 1000 / fps);
    return { recId: id, dir, mode };
  }

  private async motion(s: Session, interval: number): Promise<void> {
    // Grid points are multiples of the interval from the start: 83.3 ms divides a 60 Hz vsync by five and a 120 Hz one by ten.
    for (let k = 1; this.active === s; k++) {
      const due = s.t0 + k * interval;
      const wait = due - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait);
      else if (-wait > interval) k += Math.floor(-wait / interval);
      if (this.active !== s) return;
      if (s.written >= MOTION_MAX_BYTES) { this.mark("the recording is full: " + (MOTION_MAX_BYTES >> 20) + " MiB of frames; no more are taken"); return; }
      // A capture still in flight owns the target's single readback slot: skip the tick rather than pile up.
      if (this.waiting === 0 && this.disk.bytes < BEHIND_BYTES) void this.enqueue(() => this.tick(s)).catch(() => undefined);
    }
  }

  private async tick(s: Session): Promise<void> {
    const probe = this.probe();
    if (!probe || this.active !== s) return;
    const begin = this.clock.now();
    const png = await probe.shot();
    const sha = hash(png);
    const t = this.clock.now() - s.t0;
    s.cost = Math.round(this.clock.now() - begin);
    if (s.cost >= 100) {
      // Was the target's presenter slow (slowUs is the worst frame since the last look) or only this request?
      const st = await probe.status();
      const w = png.timing;
      this.mark("slow capture " + s.cost + " ms; worst frame " + Math.round(st.slowUs / 1000) + " ms, motion " + st.motion + ", frame " + st.frame +
        (w ? "; sent->handled " + Math.round(w.handled - w.sent) + " ms, presenter wait " + Math.round(w.waited) + " ms, png+digest " + Math.round(w.done - w.handled - w.waited) + " ms, transport " + Math.round(w.arrived - w.done) + " ms, driver " + Math.round(w.received - w.arrived) + " ms" : ""));
    }
    if (sha === s.lastSha) {
      if (s.idleFrom < 0) s.idleFrom = t;
      return;
    }
    this.addFrame(s, png, sha, "motion", [], undefined, t);
    this.persist(s);
  }

  /** `record stop`: the final tree, the sheets and a summary. A caller that gives `recId` ends only that recording. */
  async stop(recId?: string): Promise<Summary> {
    const s = this.active;
    if (!s) throw Error("No recording is running");
    if (recId !== undefined && s.trace.id !== recId) throw Error("No such recording is running");
    await this.drain();
    this.active = undefined;
    // A tick that already left the queue may have finished after the drain: nothing writes to `s` from here on.
    this.closeIdle(s, this.clock.now() - s.t0);
    s.trace.finalTree = await this.finalTree();
    await this.disk.flushed();
    // In time order and with the names steps gave to frames taken before them.
    writeText(this.fs, s.dir, s.trace);
    return summarize(s.trace, s.dir, writeSheets(this.fs, s.dir, s.trace));
  }

  /** The session ends: a recording still running keeps what it has. Its sampling loop would hold the driver open. */
  async close(): Promise<void> {
    if (this.active) await this.stop().catch(() => undefined);
    this.active = undefined;
    await this.disk.flushed();
  }

  private async finalTree(): Promise<string | undefined> {
    const probe = this.probe();
    if (!probe) return undefined;
    try { return await probe.tree(); } catch { return undefined; }
  }

  /** `record dump [--last 15s]`: the part of the ring in the last `seconds` (of the program, when it is gone; everything when omitted) as a new record. */
  async dump(seconds?: number): Promise<Summary> {
    await this.drain();
    const trace = this.ring.trace;
    trace.finalTree = (await this.finalTree()) ?? trace.finalTree;
    await this.disk.flushed();
    const now = (this.ended ?? this.clock.now()) - this.ring.t0;
    const from = seconds === undefined ? 0 : now - seconds * 1000;
    const id = "dump-" + this.wall() + "-" + ++this.counter;
    return exportRecord(this.fs, trace, this.ring.dir, this.fs.join(this.root, id), id, from);
  }

  /** The tape and the final tree of a finished record, for `replay`. */
  tape(recId: string): { steps: { n: number; t: number; params: Record<string, unknown> }[]; finalTree: string | undefined; id: string } {
    if (!/^[A-Za-z0-9._-]+$/.test(recId) || recId === "." || recId === "..") throw Error("Invalid record id");
    const dir = this.fs.join(this.root, recId);
    if (!this.fs.exists(this.fs.join(dir, "tape.jsonl"))) throw Error("No such record: " + recId);
    const steps = packets(new TextDecoder().decode(this.fs.read(this.fs.join(dir, "tape.jsonl")))) as { n: number; t: number; params: Record<string, unknown> }[];
    const treeFile = this.fs.join(dir, "final-tree.txt");
    const finalTree = this.fs.exists(treeFile) ? new TextDecoder().decode(this.fs.read(treeFile)) : undefined;
    return { steps, finalTree, id: recId };
  }
}
