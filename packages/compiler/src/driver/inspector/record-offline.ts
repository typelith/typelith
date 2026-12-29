// `record dump` when no `lith dev` is alive (it was stopped, or crashed): the ring is
// already on disk, so the dump is read from there with the same export code the live gateway uses.
import { exportRecord, parseTrace, type RecordFs, type Summary } from "./record-trace.ts";

/** `15s`, `1500ms`, `2m` or a bare number of seconds. */
export function parseDuration(text: string): number {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(text);
  if (!m) throw Error("Expected a duration such as 15s");
  const n = Number(m[1]);
  return m[2] === "ms" ? n / 1000 : m[2] === "m" ? n * 60 : n;
}

export function dumpFromDisk(fs: RecordFs, root: string, which: "ring" | "ring-prev", seconds: number | undefined, wall: number): Summary {
  const dir = fs.join(root, which);
  if (!fs.exists(fs.join(dir, "trace.jsonl"))) throw Error("No flight recorder ring in " + dir);
  const text = (name: string): string => new TextDecoder().decode(fs.read(fs.join(dir, name)));
  const trace = parseTrace(text("trace.jsonl"), fs.exists(fs.join(dir, "tape.jsonl")) ? text("tape.jsonl") : "");
  // The driver may have died between a row and the frame it names.
  trace.frames = trace.frames.filter(f => fs.exists(fs.join(dir, f.file)));
  const latest = Math.max(0, ...trace.frames.map(f => f.t), ...trace.steps.map(s => s.t));
  const from = seconds === undefined ? 0 : latest - seconds * 1000;
  const id = "dump-" + wall;
  return exportRecord(fs, trace, dir, fs.join(root, id), id, from);
}
