// `lith inspect replay <recordDir> [--until N]`: restart the target, play the recorded tape back through the
// same `Lith.interact` path with a recording running, then compare the final tree and the anomaly tags.
import { encodePacket } from "../../host/cdp.ts";
import { KEY_COMPOSING, KEY_PLATFORM } from "../inspector/recorder.ts";
type Query = (method: string, params: object) => Promise<unknown>;

interface Tape { id: string; steps: { n: number; params: object }[]; finalTree?: string }
interface Stopped { recId: string; dir: string; anomalies: string[]; frames: number }

function firstDifference(a: string, b: string): string | undefined {
  if (a === b) return undefined;
  const x = a.split("\n"), y = b.split("\n");
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) return "line " + (i + 1) + ": recorded " + encodePacket([x[i] ?? ""]) + ", replayed " + encodePacket([y[i] ?? ""]);
  }
  return undefined;
}

function recordId(dir: string): string {
  const parts = dir.split(/[\\/]+/).filter(s => s.length);
  const id = parts[parts.length - 1];
  if (!id) throw Error("Expected a record directory");
  // The session finds a record by its name among its own: a path to another directory must not replay a record that shares it
  if (parts.length > 1 && (parts.at(-3) !== ".lith" || parts.at(-2) !== "records")) throw Error("Only a record of this session can be replayed (.lith/records/<id>, or <id>), not " + dir);
  return id;
}

async function ready(call: Query): Promise<void> {
  let last = "";
  // After a hard restart the target needs a moment to register and present its first frame.
  for (let i = 0; i < 600; i++) {
    try { await call("Lith.getTree", {}); return; }
    catch (e) { last = e instanceof Error ? e.message : String(e); }
    await new Promise<void>(r => setTimeout(r, 100));
  }
  throw Error("The target did not come back after the restart: " + last);
}

/** Points between press and release from which a person dragged; less is an unsteady click. */
const DRAG = 4;

export async function replay(call: Query, dir: string, until: number | undefined, reset: boolean): Promise<unknown> {
  const tape = await call("Lith.recordTape", { recId: recordId(dir) }) as Tape;
  // A person's pointer: a move is a move, a press is a click there; the release is part of the click.
  let skippedKeys = 0, flattenedDrags = 0;
  let press: { x?: number; y?: number } | undefined;
  const real = (params: object): object | undefined => {
    const p = params as { action?: string; phase?: number; x?: number; y?: number };
    if (p.action === "realkey") {
      const k = params as { kind: number; id: number; flags: number };
      // Keys the edit core took (typing into a field) or an IME composed never reached T1 as keys: they cannot be re-driven
      // from here. Every other key is played as T1 heard it.
      if ((k.flags & (KEY_PLATFORM | KEY_COMPOSING)) !== 0) { skippedKeys++; return undefined; }
      return { action: "key", kind: k.kind, id: k.id, flags: k.flags };
    }
    if (p.action !== "real") return params;
    // A drag still plays as a click where it began: say so instead of blaming the tree.
    if (p.phase === 1) press = p;
    else if (p.phase !== 2 && press) {
      if (Math.hypot(p.x! - press.x!, p.y! - press.y!) >= DRAG) flattenedDrags++;
      press = undefined;
    }
    return p.phase === 2 ? { action: "move", x: p.x, y: p.y } : p.phase === 1 ? { action: "click", x: p.x, y: p.y } : undefined;
  };
  const steps = tape.steps.filter(s => until === undefined || s.n <= until).map(s => ({ ...s, params: real(s.params) })).filter(s => s.params !== undefined);
  if (reset) {
    const reload = await call("Lith.reload", { hard: true }) as { revision: number };
    const status = await call("Lith.awaitRevision", { revision: reload.revision }) as { state: string; code?: string };
    // An error leaves the old window, with whatever was done to it
    if (status.state !== "restart") throw Error("Nothing was replayed: the program was not restarted, the session is at " + status.state + (status.code ? " (" + status.code + ")" : ""));
  }
  await ready(call);
  const { recId } = await call("Lith.recordStart", {}) as { recId: string };
  let played = 0;
  try {
    for (const step of steps) {
      const before = await call("Lith.awaitRevision", {}) as { state: string };
      if (before.state === "PAUSED") break;
      const action = await call("Lith.interact", step.params!) as { state: string; revision: number };
      if (action.state === "PAUSED") break;
      await call("Lith.awaitRevision", { revision: action.revision });
      played++;
    }
  } catch (error) {
    // The recording belongs to the session, not to this client: nothing else would end it
    try { await call("Lith.recordStop", { recId }); } catch { /* the session is gone too */ }
    throw error;
  }
  const stopped = await call("Lith.recordStop", { recId }) as Stopped;
  const complete = until === undefined && played === steps.length && skippedKeys === 0 && flattenedDrags === 0;
  const now = (await call("Lith.recordTape", { recId: stopped.recId }) as Tape).finalTree;
  const diff = complete && tape.finalTree !== undefined && now !== undefined ? firstDifference(tape.finalTree, now) : undefined;
  return { replayed: played, of: steps.length, skippedKeys, flattenedDrags, recId: stopped.recId, dir: stopped.dir, anomalies: stopped.anomalies,
    sameTree: complete && tape.finalTree !== undefined && now !== undefined ? diff === undefined : null, diff };
}
