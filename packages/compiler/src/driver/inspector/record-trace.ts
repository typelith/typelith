// What a recording is on disk: `frames/NNN_+TTTTms_<tag>.png` (1:1 originals), `sheet_NN.png`, `trace.jsonl`
// (causal summary with anomaly tags), `tape.jsonl` (the deterministic physical event tape `replay` plays back) and
// `final-tree.txt` (the tree signature a replay must reproduce). Everything here is a pure function of a `Trace` and a
// small file interface, so the live recorder, `record dump` and the offline dump after a crash share one code path.
import { decodePng, encodePng, pngSize } from "./png.ts";
import { chooseLayout, pad, paginate, renderSheet, titleText, type Cell } from "./sheet.ts";
import { decodePacket, encodePacket } from "../../host/cdp.ts";
import { hoverThrash, HOVER_THRASH, type PointerSample } from "./anomaly.ts";

/** The operations that need not end before the next line runs. */
export interface LaterFs {
  write(path: string, data: Uint8Array | string): Promise<void>;
  append(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
}

export interface RecordFs {
  /** The same files without holding the event loop. A file system in memory has none. */
  later?: LaterFs | undefined;
  mkdirp(path: string): void;
  write(path: string, data: Uint8Array | string): void;
  append(path: string, text: string): void;
  read(path: string): Uint8Array;
  exists(path: string): boolean;
  remove(path: string): void;
  rename(from: string, to: string): void;
  join(...parts: string[]): string;
}

/** One physical event as T1 hears it (`EventSeg` kind and window point), kept for the tape. */
export interface Phys { kind: number; x?: number; y?: number; id?: number; dx?: number; dy?: number; flags?: number }

/** The resolved form of one interaction: replayable parameters and the physical events T1 hears. */
export interface Interaction {
  action: string;
  ref?: string | undefined;
  role?: string | undefined;
  name?: string | undefined;
  /** The window point a pointer action ended on. */
  x?: number | undefined;
  y?: number | undefined;
  /** The node under that point before the action (`#backendNodeId`, a stable `ref`, or `role:name`). */
  hit?: string | undefined;
  occluded?: boolean | undefined;
  /** The `Lith.interact` parameters that replay this step (selectors by role/name, pointer by window point). */
  params: Record<string, unknown>;
  events: Phys[];
}

export interface StepRec extends Interaction {
  /** Worst presenter frame during this interaction, in microseconds. */
  slowUs?: number | undefined;
  n: number;
  /** Milliseconds since the session began. */
  t: number;
  tags: string[];
  /** The frame this step produced. */
  frame?: number | undefined;
}

export interface FrameRec {
  n: number;
  t: number;
  file: string;
  w: number;
  h: number;
  /** `click -> @e3`, `motion`, ... */
  action: string;
  step?: number | undefined;
  tags: string[];
  /** Milliseconds the sampling capture took (the target's readback and the transfer), 0 when not measured. */
  cost?: number | undefined;
}

export interface Trace {
  id: string;
  mode: "settled" | "motion";
  fps?: number | undefined;
  /** Wall clock at t = 0. */
  started: number;
  steps: StepRec[];
  frames: FrameRec[];
  idles: { t: number; ms: number }[];
  marks: { t: number; note: string }[];
  finalTree?: string | undefined;
}

export function emptyTrace(id: string, mode: "settled" | "motion", started: number, fps?: number): Trace {
  return { id, mode, fps, started, steps: [], frames: [], idles: [], marks: [] };
}

/** `frames/NNN_+TTTTms_<tag>.png` */
export function frameFile(n: number, t: number, action: string, tags: readonly string[]): string {
  const word = action.split(" ")[0]!.replace(/[^A-Za-z0-9]/g, "") || "frame";
  return "frames/" + pad(n, 3) + "_+" + pad(t, 4) + "ms_" + word + (tags.length ? "-" + tags[0] : "") + ".png";
}

const POINTER = ["click", "hover", "move", "hoverOut", "drag"];

export function isPointer(s: StepRec): boolean { return POINTER.includes(s.action); }

/** Add HOVER_THRASH to the steps of `pointer` (and their frames) that end a burst of enter/leave events. */
export function scoreThrash(trace: Trace, pointer: readonly StepRec[]): void {
  const samples: PointerSample[] = pointer.map(s => ({ t: s.t, hit: s.action === "hoverOut" ? undefined : s.hit }));
  for (const i of hoverThrash(samples)) {
    const step = pointer[i]!;
    if (!step.tags.includes(HOVER_THRASH)) step.tags.push(HOVER_THRASH);
    // The frames of the newest steps are the last ones.
    for (let f = trace.frames.length - 1; f >= 0 && step.frame !== undefined; f--) {
      const frame = trace.frames[f]!;
      if (frame.n < step.frame) break;
      if (frame.n === step.frame && !frame.tags.includes(HOVER_THRASH)) frame.tags.push(HOVER_THRASH);
    }
  }
}

export function anomalies(trace: Trace): string[] {
  const all = new Set<string>();
  for (const s of trace.steps) for (const t of s.tags) all.add(t);
  return [...all];
}

function line(o: object): string { return encodePacket(o) + "\n"; }

type Rows = Pick<Trace, "steps" | "frames" | "idles" | "marks">;

/** Steps, frames, idles and marks in time order. Runs of `move` steps fold to one summary. */
function rowsText(trace: Rows): string {
  const rows: { t: number; order: number; text: string }[] = [];
  for (let i = 0; i < trace.steps.length; i++) {
    const s = trace.steps[i]!;
    if (s.action === "move") {
      let j = i;
      while (j + 1 < trace.steps.length && trace.steps[j + 1]!.action === "move" && trace.steps[j + 1]!.t - trace.steps[j]!.t < 500) j++;
      if (j > i) {
        const last = trace.steps[j]!;
        const tags = [...new Set(trace.steps.slice(i, j + 1).flatMap(x => x.tags))];
        rows.push({ t: s.t, order: 0, text: line({ type: "pointer", t: s.t, t1: last.t, count: j - i + 1, from: [s.x, s.y], to: [last.x, last.y], tags }) });
        i = j;
        continue;
      }
    }
    rows.push({ t: s.t, order: 0, text: line({ type: "step", n: s.n, t: s.t, action: s.action, ref: s.ref, role: s.role, name: s.name,
      x: s.x, y: s.y, hit: s.hit, occluded: s.occluded, frame: s.frame, slowUs: s.slowUs, tags: s.tags }) });
  }
  for (const f of trace.frames) rows.push({ t: f.t, order: 1, text: line({ type: "frame", n: f.n, t: f.t, file: f.file, w: f.w, h: f.h, action: f.action, step: f.step, tags: f.tags, cost: f.cost }) });
  for (const i of trace.idles) rows.push({ t: i.t, order: 1, text: line({ type: "idle", t: i.t, ms: i.ms, label: "idle +" + Math.round(i.ms) + "ms" }) });
  for (const m of trace.marks) rows.push({ t: m.t, order: 2, text: line({ type: "mark", t: m.t, note: m.note }) });
  rows.sort((a, b) => a.t - b.t || a.order - b.order);
  return rows.map(r => r.text).join("");
}

/** `trace.jsonl`: the meta line, then the rows. */
export function traceText(trace: Trace): string {
  return line({ type: "meta", id: trace.id, mode: trace.mode, fps: trace.fps, started: trace.started, anomalies: anomalies(trace) }) + rowsText(trace);
}

export function tapeText(steps: readonly StepRec[]): string {
  return steps.map(s => line({ n: s.n, t: s.t, params: s.params, events: s.events })).join("");
}

/** The packets of a `.jsonl` file. A writer that died in the middle of a line leaves a last one that does not parse: it is dropped. */
export function packets(text: string): unknown[] {
  const lines = text.split("\n");
  const torn = lines.pop()!;
  const out = lines.filter(l => l.length).map(l => decodePacket(l));
  if (torn.length) try { out.push(decodePacket(torn)); } catch { /* half a line */ }
  return out;
}

/** Rebuild what `ring` kept on disk (steps, frames, idles, marks) from its two text files. */
export function parseTrace(trace: string, tape: string): Trace {
  const rows = packets(trace) as Record<string, unknown>[];
  const meta = rows.find(r => r["type"] === "meta") as { id: string; mode: "settled" | "motion"; fps?: number; started: number } | undefined;
  if (!meta) throw Error("record trace has no meta line");
  const out = emptyTrace(meta.id, meta.mode, meta.started, meta.fps);
  const tapes = new Map<number, { t: number; params: Record<string, unknown>; events: Phys[] }>();
  for (const t of packets(tape) as { n: number; t: number; params: Record<string, unknown>; events: Phys[] }[]) tapes.set(t.n, t);
  for (const r of rows) {
    if (r["type"] === "step") {
      const t = tapes.get(r["n"] as number);
      out.steps.push({ n: r["n"] as number, t: r["t"] as number, action: r["action"] as string, ref: r["ref"] as string | undefined,
        role: r["role"] as string | undefined, name: r["name"] as string | undefined, x: r["x"] as number | undefined,
        y: r["y"] as number | undefined, hit: r["hit"] as string | undefined, occluded: r["occluded"] as boolean | undefined,
        slowUs: r["slowUs"] as number | undefined, params: t?.params ?? {}, events: t?.events ?? [], tags: (r["tags"] as string[] | undefined) ?? [], frame: r["frame"] as number | undefined });
    } else if (r["type"] === "frame") {
      out.frames.push({ n: r["n"] as number, t: r["t"] as number, file: r["file"] as string, w: r["w"] as number, h: r["h"] as number,
        action: r["action"] as string, step: r["step"] as number | undefined, tags: (r["tags"] as string[] | undefined) ?? [] });
    } else if (r["type"] === "idle") out.idles.push({ t: r["t"] as number, ms: r["ms"] as number });
    else if (r["type"] === "mark") out.marks.push({ t: r["t"] as number, note: r["note"] as string });
  }
  // Folded pointer rows carry no steps; the tape has them all.
  for (const [n, t] of tapes) {
    if (!out.steps.some(s => s.n === n)) out.steps.push({ n, t: t.t, action: String(t.params["action"] ?? "move"), params: t.params, events: t.events, tags: [] });
  }
  out.steps.sort((a, b) => a.n - b.n);
  return out;
}

/** The text files of a record. */
export function textFiles(trace: Trace): { name: string; text: string }[] {
  const files = [{ name: "tape.jsonl", text: tapeText(trace.steps) }, { name: "trace.jsonl", text: traceText(trace) }];
  if (trace.finalTree !== undefined) files.push({ name: "final-tree.txt", text: trace.finalTree });
  return files;
}

/** Write them anew. A crash leaves each file as it was or complete. */
export function writeText(fs: RecordFs, dir: string, trace: Trace): void {
  for (const { name, text } of textFiles(trace)) {
    const path = fs.join(dir, name);
    fs.write(path + ".new", text);
    fs.rename(path + ".new", path);
  }
}

/** What a running recording gained, for the end of its two files. The cost is that of `more`, however long the recording is. */
export function addedText(more: Rows): { name: string; text: string }[] {
  return [{ name: "tape.jsonl", text: tapeText(more.steps) }, { name: "trace.jsonl", text: rowsText(more) }].filter(f => f.text !== "");
}

/** Frame cell label: `click -> @e3` is already in `action`. */
export function cellTitle(f: FrameRec, ordinal: number): string {
  return titleText(ordinal, f.t, f.action, f.tags.length > 0);
}

/** `sheet_NN.png` for all frames of `dir`. Returns the names written. */
export function writeSheets(fs: RecordFs, dir: string, trace: Trace): string[] {
  if (!trace.frames.length) return [];
  const read = (rec: FrameRec) => fs.read(fs.join(dir, rec.file));
  const first = pngSize(read(trace.frames[0]!));
  const layout = chooseLayout(first.w, first.h);
  const names: string[] = [];
  paginate(trace.frames, layout.per).forEach((page, p) => {
    const cells: Cell[] = page.map(rec => ({ frame: decodePng(read(rec)), title: cellTitle(rec, rec.n) }));
    const name = "sheet_" + pad(p + 1, 2) + ".png";
    fs.write(fs.join(dir, name), encodePng(renderSheet(layout, cells)));
    names.push(name);
  });
  return names;
}

export interface Summary {
  recId: string;
  dir: string;
  mode: string;
  steps: number;
  frames: number;
  idleMs: number;
  sheets: string[];
  anomalies: string[];
  durationMs: number;
}

export function summarize(trace: Trace, dir: string, sheets: string[]): Summary {
  const last = Math.max(0, ...trace.frames.map(f => f.t), ...trace.steps.map(s => s.t));
  return { recId: trace.id, dir, mode: trace.mode, steps: trace.steps.length, frames: trace.frames.length,
    idleMs: Math.round(trace.idles.reduce((a, i) => a + i.ms, 0)), sheets, anomalies: anomalies(trace), durationMs: Math.round(last) };
}

/**
 * Export the part of `src` (a trace living in `srcDir`) from time `from` on as a new record in `dstDir`: frames renamed
 * and renumbered from 1, times rebased to the first kept item, then sheets. The source stays untouched.
 */
export function exportRecord(fs: RecordFs, src: Trace, srcDir: string, dstDir: string, id: string, from: number): Summary {
  const steps = src.steps.filter(s => s.t >= from);
  const kept = src.frames.filter(f => f.t >= from);
  const base = Math.min(...kept.map(f => f.t), ...steps.map(s => s.t), Infinity);
  const t0 = base === Infinity ? 0 : base;
  const out = emptyTrace(id, src.mode, src.started + t0, src.fps);
  out.finalTree = src.finalTree;
  fs.mkdirp(fs.join(dstDir, "frames"));
  const renumber = new Map<number, number>();
  kept.forEach((f, i) => renumber.set(f.n, i + 1));
  const stepNo = new Map<number, number>();
  steps.forEach((s, i) => stepNo.set(s.n, i + 1));
  for (const f of kept) {
    const n = renumber.get(f.n)!, t = f.t - t0;
    const file = frameFile(n, t, f.action, f.tags);
    fs.write(fs.join(dstDir, file), fs.read(fs.join(srcDir, f.file)));
    out.frames.push({ ...f, n, t, file, step: f.step === undefined ? undefined : stepNo.get(f.step) });
  }
  for (const s of steps) {
    out.steps.push({ ...s, n: stepNo.get(s.n)!, t: s.t - t0, tags: [...s.tags], frame: s.frame === undefined ? undefined : renumber.get(s.frame) });
  }
  for (const i of src.idles) if (i.t >= from) out.idles.push({ t: i.t - t0, ms: i.ms });
  for (const m of src.marks) if (m.t >= from) out.marks.push({ t: m.t - t0, note: m.note });
  writeText(fs, dstDir, out);
  return summarize(out, dstDir, writeSheets(fs, dstDir, out));
}
