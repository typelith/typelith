// Anomaly taggers. They are pure functions of what the recorder observed around one interaction, so the
// same rules score a live recording and a replay, and the unit tests need no target.
export const DEAD_CLICK = "DEAD_CLICK";
export const OCCLUDED = "OCCLUDED";
export const HOVER_THRASH = "HOVER_THRASH";
export const LAYOUT_OVERFLOW = "LAYOUT_OVERFLOW";
export const IME_DROPPED = "IME_DROPPED";
export const JANK = "JANK";
export const ERROR = "ERROR";

/** A frame that takes longer than two 60 Hz vsyncs. */
export const JANK_US = 33_334;
/** In/out events within this window make a thrash... */
export const THRASH_WINDOW_MS = 200;
/** ...when there are at least this many. */
export const THRASH_EVENTS = 4;

export interface Observation {
  action: string;
  /** The pointer's target was covered by another node at the click point (`DOM.getNodeForLocation` before the click). */
  occluded: boolean;
  /** Nothing visible changed: same pixels, same tree and no scene commit after the interaction. */
  unchanged: boolean;
  /** Console output or an exception reached the gateway during the interaction. */
  logged: number;
  /** Uncaught exceptions during the interaction. */
  exceptions: number;
  /** Slowest frame T0 reported since the last sample, in microseconds. */
  slowUs: number;
  /** Overflow lint issues that did not exist before the interaction. */
  newOverflow: number;
  shifted: boolean;
  /** The text session and composition state before and after, when the target reports it. */
  ime?: { before: { session: number; composing: boolean }; after: { session: number; composing: boolean } } | undefined;
}

/** Tags of one interaction, in a stable order. */
export function tagStep(o: Observation): string[] {
  const tags: string[] = [];
  if (o.action === "click") {
    if (o.occluded) tags.push(DEAD_CLICK, OCCLUDED);
    else if (o.unchanged && o.logged === 0 && o.exceptions === 0) tags.push(DEAD_CLICK);
  }
  if (o.newOverflow > 0) tags.push(LAYOUT_OVERFLOW);
  if (o.shifted) tags.push("LAYOUT_SHIFT");
  // Composition was running and the field it belonged to is gone or lost focus.
  if (o.ime && o.ime.before.composing && o.ime.after.session !== o.ime.before.session) tags.push(IME_DROPPED);
  if (o.slowUs > JANK_US) tags.push(JANK);
  if (o.exceptions > 0) tags.push(ERROR);
  return tags;
}

export interface PointerSample {
  /** Milliseconds since the session began. */
  t: number;
  /** The node under the pointer afterwards (`undefined`: none, i.e. the pointer left the window or is over nothing). */
  hit: string | undefined;
}

/** Indices of samples that end a window of at least `THRASH_EVENTS` enter/leave events inside `THRASH_WINDOW_MS`. */
export function hoverThrash(samples: readonly PointerSample[]): number[] {
  // A change of hit is a leave of the old node and an enter of the new one.
  const events: number[] = [0];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!.hit, b = samples[i]!.hit;
    events.push(a === b ? 0 : (a !== undefined ? 1 : 0) + (b !== undefined ? 1 : 0));
  }
  const flagged: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    let total = 0;
    for (let j = i; j >= 0 && samples[i]!.t - samples[j]!.t < THRASH_WINDOW_MS; j--) total += events[j]!;
    if (total >= THRASH_EVENTS) flagged.push(i);
  }
  return flagged;
}
