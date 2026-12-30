// The test-only trace text of the native host — the transaction record disassembler (driver.ts traceTransactions) and the
// node-call log (session.ts, traceNodeCalls). Only the test-only '@lapisui/core/native-test' entry (host/testing/probe.ts) imports this module; a production
// program never loads it, so none of this is in its build (the hooks it installs stay undefined there).
import type { TxRecord } from "../native/driver.js";
import { setNodeTrace, type NodeTraceArg } from "../native/session.js";

/** PathFlag: KeepStart | KeepEnd | KeepDash (crates/lapis/src/wire.rs). */
const KEEP_TRIM = 16 | 32 | 256;

function hex8(n: number): string {
  let s = "";
  let x = n;
  for (let i = 0; i < 8; i++) {
    const d = x % 16;
    s = "0123456789abcdef".charAt(d) + s;
    x = Math.floor(x / 16);
  }
  return "#" + s;
}

/** Image id form: index.generation. */
function imgName(id: number): string {
  return String(id % 65536) + "." + String(Math.floor(id / 65536));
}

/** Value id form: vSlot.generation. */
function valueName(id: number): string {
  return "v" + String(id % 16777216) + "." + String(Math.floor(id / 16777216));
}

/** Bound property: Prop number or 64 + ColorSlot. */
function bindPropName(p: number): string {
  switch (p) {
    case 0: return "x";
    case 1: return "y";
    case 2: return "scaleX";
    case 3: return "scaleY";
    case 4: return "opacity";
    case 7: return "scrollX";
    case 8: return "scrollY";
    case 9: return "rotate";
    case 10: return "strokeStart";
    case 11: return "strokeEnd";
    case 12: return "strokeDashoffset";
    case 64: return "backgroundColor";
    case 65: return "borderColor";
  }
  return "prop " + p;
}

/** Group id form: slot.generation (low 8 bits). */
export function groupName(id: number): string {
  return String(id % 16777216) + "." + String(Math.floor(id / 16777216));
}

function at(v: number[], k: number): number {
  return v[k]!;
}

function motionText(v: number[], k: number): string {
  if (at(v, k) === 0) return "";
  if (at(v, k) === 1) return " curve " + at(v, k + 1) + "ms (" + at(v, k + 2) + " " + at(v, k + 3) + " " + at(v, k + 4) + " " + at(v, k + 5) + ")";
  if (at(v, k) === 3) return " decay (" + at(v, k + 2) + " " + at(v, k + 3) + " " + at(v, k + 4) + " " + at(v, k + 5) + ")";
  return " spring (" + at(v, k + 2) + " " + at(v, k + 3) + " " + at(v, k + 4) + ")";
}

// f32 of a GestureRec (at most three decimals; NaN = unlimited)
function g3(x: number): string {
  return x !== x ? "*" : String(Math.round(x * 1000) / 1000);
}

function gestureText(g: string, v: number[]): string {
  const kind = at(v, 0);
  if (kind === 0) return "gesture " + g + " none";
  const f = at(v, 1);
  let s = "gesture " + g + (kind === 1 ? " drag" : kind === 2 ? " pinch" : " kind " + kind);
  if ((f & 3) === 1) s += " axis-x";
  if ((f & 3) === 2) s += " axis-y";
  if ((f & 4) !== 0) s += " direction-lock";
  if ((f & 8) !== 0) s += " momentum";
  if ((f & 16) !== 0) s += " snap-to-origin";
  if ((f & 32) !== 0) s += " elastic " + g3(at(v, 5));
  if ((f & 64) !== 0) s += " disarmed";
  s += " " + (at(v, 2) === 0 ? "-" : valueName(at(v, 2))) + " " + (at(v, 3) === 0 ? "-" : valueName(at(v, 3)));
  if (at(v, 2) === 0 && at(v, 3) === 0) return "gesture " + g + (kind === 1 ? " drag" : " pinch") + " none";
  if (kind === 1) s += " threshold " + g3(at(v, 4)) + " x [" + g3(at(v, 6)) + ", " + g3(at(v, 7)) + "] y [" + g3(at(v, 8)) + ", " + g3(at(v, 9)) + "]";
  else s += " scale [" + g3(at(v, 10)) + ", " + g3(at(v, 11)) + "]";
  s += " spring (" + g3(at(v, 12)) + " " + g3(at(v, 13)) + " " + g3(at(v, 14)) + ")";
  if (at(v, 15) !== 0) s += " friction " + g3(at(v, 15));
  const n = at(v, 16);
  if (n > 0) {
    s += " snaps";
    for (let j = 0; j < n; j++) s += " " + g3(at(v, 17 + j));
  }
  return s;
}

function boxFlags(f: number): string {
  let s = "";
  if ((f & 1) !== 0) s += " clip";
  if ((f & 2) !== 0) s += " size-scale";
  if ((f & 4) !== 0) s += " no-move";
  if ((f & 8) !== 0) s += " keep-opacity";
  if ((f & 16) !== 0) s += " instant-size";
  if ((f & 32) !== 0) s += " instant-opacity";
  return s;
}

/** Text form of one command (both sides of the ui/ trace cases print identical lines). */
export function formatRecord(r: TxRecord): string {
  const v = r.v;
  const g = groupName(r.id);
  switch (r.op) {
    case "icons":
      return "icons " + at(v, 0);
    case "insert":
      return "insert " + g + " into " + groupName(at(v, 0)) + " before " + (at(v, 1) === 0 ? "end" : groupName(at(v, 1)));
    case "remove":
      return "remove " + g + (at(v, 4) === 0 ? "" : " exit opacity " + at(v, 0) + " dx " + at(v, 1) + " dy " + at(v, 2) + " scale " + at(v, 3)) + motionText(v, 4);
    case "box":
      return "box " + g + " " + at(v, 0) + " " + at(v, 1) + " " + at(v, 2) + " " + at(v, 3) + " opacity " + at(v, 4) + boxFlags(at(v, 5)) + motionText(v, 6);
    case "paint":
      return "paint " + g + " bg " + hex8(at(v, 0)) + " border " + hex8(at(v, 1)) + " " + at(v, 2) + " radius " + at(v, 3) + " shadow " + hex8(at(v, 4)) + " " + at(v, 5) + " " + at(v, 6) + " " + at(v, 7) + " " + at(v, 8) +
        (at(v, 10) === 0 ? "" : " ring " + hex8(at(v, 9)) + " " + at(v, 10) + " offset " + hex8(at(v, 12)) + " " + at(v, 11)) +
        (at(v, 13) === 0 ? "" : " anim" + ((at(v, 13) & 1) !== 0 ? " colors" : "") + ((at(v, 13) & 4) !== 0 ? " shadow" : "") + motionText(v, 14)) +
        (v.length < 24 ? "" : " corners " + at(v, 20) + " " + at(v, 21) + " " + at(v, 22) + " " + at(v, 23));
    case "glyphs": {
      // icon (font = 2): icon number and top-left of the square
      if (at(v, 2) === 2) return "icon " + g + " " + hex8(at(v, 0)) + " " + at(v, 1) + (at(v, 3) === 0 ? " none" : " #" + at(v, 4) + " at " + at(v, 5) + " " + at(v, 6)) + motionText(v, 4 + at(v, 3) * 3);
      // low 8 bits of font are the face (1 = synthetic bold), high bits synthetic italic and text decoration; with decoration each line ends with a marker (glyph 0xffffffff)
      let text = "";
      let last = 0;
      let ends = "";
      const n = at(v, 3);
      for (let k = 0; k < n; k++) {
        const glyph = at(v, 4 + k * 3);
        if (glyph === 0xffffffff) { ends += " " + at(v, 4 + k * 3 + 1); continue; }
        // placeholder glyphs for non-ASCII (crates/lapis/src/atlas.rs: 190 full-width box, 191 narrow box, 192 zero width)
        text += glyph === 190 ? "\u25a1" : glyph === 191 ? "\u25af" : glyph === 192 ? "" : String.fromCharCode(glyph + 32);
        last = at(v, 4 + k * 3 + 1);
      }
      const base = n === 0 ? 0 : at(v, 4 + 2);
      const font = at(v, 2);
      const flags = ((font & 0xff) === 3 || (font & 0xff) === 4 ? " mono" : "") + ((font & 0xff) === 1 || (font & 0xff) === 4 ? " bold" : "") + ((font & 0x100) !== 0 ? " italic" : "") + ((font & 0x200) !== 0 ? " underline" : "") +
        ((font & 0x400) !== 0 ? " line-through" : "") + ((font & 0x800) !== 0 ? " overline" : "");
      return "glyphs " + g + " " + hex8(at(v, 0)) + " " + at(v, 1) + flags + " " + JSON.stringify(text) + " last-x " + last + " baseline " + base + (ends === "" ? "" : " line-ends" + ends) + motionText(v, 4 + n * 3);
    }
    case "loop": {
      // prop = Prop.Count (13): remove all
      if (at(v, 3) === 0) return "loop " + g + (at(v, 0) === 13 ? " stop" : " prop " + at(v, 0) + " none");
      let keys = "";
      for (let k = 0; k < at(v, 3); k++) {
        const q = 4 + k * 6;
        keys += " " + at(v, q) + ":" + at(v, q + 1) + " (" + at(v, q + 2) + " " + at(v, q + 3) + " " + at(v, q + 4) + " " + at(v, q + 5) + ")";
      }
      return "loop " + g + " prop " + at(v, 0) + ((at(v, 1) & 1) !== 0 ? " rel-h" : "") + " period " + at(v, 2) + "ms" + keys;
    }
    case "animate":
      return "animate " + g + " prop " + at(v, 0) + " flags " + at(v, 1) + " from " + at(v, 2) + " to " + at(v, 3) + " v " + at(v, 4) + motionText(v, 5) +
        (v.length > 11 ? " delay " + at(v, 11) + "ms" : "");
    case "delay":
      return "delay " + g + " " + at(v, 0) + "ms";
    case "color":
      return "color " + g + " slot " + at(v, 0) + ((at(v, 1) & 1) !== 0 ? " from " + hex8(at(v, 2)) : "") + " to " + hex8(at(v, 3)) + motionText(v, 5) +
        (at(v, 4) === 0 ? "" : " delay " + at(v, 4) + "ms");
    case "keyframes": {
      let keys = "";
      for (let k = 0; k < at(v, 3); k++) {
        const q = 8 + k * 6;
        keys += " " + at(v, q) + ":" + at(v, q + 1) + " (" + at(v, q + 2) + " " + at(v, q + 3) + " " + at(v, q + 4) + " " + at(v, q + 5) + ")";
      }
      if (at(v, 3) === 0) return "keyframes " + g + " prop " + at(v, 0) + " none";
      return "keyframes " + g + " prop " + at(v, 0) + ((at(v, 1) & 1) !== 0 ? " rel-h" : "") + " period " + at(v, 2) + "ms x" + at(v, 4) + " dir " + at(v, 5) +
        " fill " + at(v, 6) + (at(v, 7) === 0 ? "" : " delay " + at(v, 7) + "ms") + keys;
    }
    case "font":
      return "font lith-mono " + at(v, 0) + " glyphs";
    case "inline": {
      // inline piece background (rect: x y w h and four corner radii), decoration line (line: x y w thickness style), focus ring (ring)
      let out = "inline " + g;
      if (at(v, 0) === 0) return out + " none";
      for (let j = 0; j < at(v, 0); j++) {
        const q = 1 + j * 10;
        const kind = at(v, q);
        const box = " " + at(v, q + 2) + " " + at(v, q + 3) + " " + at(v, q + 4) + " " + at(v, q + 5);
        if (kind === 1) out += " | rect " + hex8(at(v, q + 1)) + box + (at(v, q + 6) + at(v, q + 7) + at(v, q + 8) + at(v, q + 9) === 0 ? "" : " r " + at(v, q + 6) + " " + at(v, q + 7) + " " + at(v, q + 8) + " " + at(v, q + 9));
        else if (kind === 2) out += " | line " + hex8(at(v, q + 1)) + box + " " + ["solid", "double", "dotted", "dashed", "wavy"][at(v, q + 6)];
        else out += " | ring " + hex8(at(v, q + 1)) + box + " " + at(v, q + 6) + " " + at(v, q + 7);
      }
      return out;
    }
    case "upload":
      return "upload img " + imgName(r.id) + " " + at(v, 0) + "x" + at(v, 1);
    case "release":
      return "release img " + imgName(r.id);
    case "image":
      if (at(v, 0) === 0) return "image " + g + " none";
      return "image " + g + " img " + imgName(at(v, 0)) + " at " + at(v, 1) + " " + at(v, 2) + " " + at(v, 3) + " " + at(v, 4) + " clip " + at(v, 5) + " " + at(v, 6) + " " + at(v, 7) + " " + at(v, 8);
    case "anchor": {
      if (at(v, 0) === 0) return "anchor " + g + " none";
      const m = at(v, 1);
      if ((m & 64) !== 0) return "anchor " + g + " arrow of " + groupName(at(v, 0));
      const side = m % 4;
      const align = Math.floor(m / 4) % 4;
      return "anchor " + g + " to " + groupName(at(v, 0)) + " " + (side === 0 ? "bottom" : side === 1 ? "top" : side === 2 ? "right" : "left") +
        (align === 0 ? "-start" : align === 2 ? "-end" : "") + ((m & 16) !== 0 ? " flip" : "") + ((m & 32) !== 0 ? " shift" : "") + ((m & 256) !== 0 ? " fit" : "") + " gap " + at(v, 2) + " pad " + at(v, 3) +
        ((m & 128) !== 0 ? " rect " + at(v, 4) + " " + at(v, 5) + " " + at(v, 6) + " " + at(v, 7) : "");
    }
    case "scroll":
      return "scroll " + g + " content " + at(v, 0) + " " + at(v, 1) + " friction " + at(v, 2) + ((at(v, 3) & 1) !== 0 ? " lock-x" : "") + ((at(v, 3) & 2) !== 0 ? " lock-y" : "") + ((at(v, 3) & 8) !== 0 ? " quiet" : "");
    // value table
    case "value":
      return "value " + valueName(r.id) + " = " + at(v, 1) + ((at(v, 0) & 1) !== 0 ? " color" : "") + ((at(v, 0) & 2) !== 0 ? " subscribed" : "");
    case "value-set":
      return "value-set " + valueName(r.id) + " = " + at(v, 1) + ((at(v, 0) & 1) !== 0 ? " keep-velocity" : "");
    case "value-animate":
      return "value-animate " + valueName(r.id) + " to " + at(v, 3) + ((at(v, 0) & 1) !== 0 ? " from " + at(v, 2) : "") + ((at(v, 0) & 2) !== 0 ? " v " + at(v, 4) : "") +
        motionText(v, 5) + (at(v, 1) === 0 ? "" : " delay " + at(v, 1) + "ms") + ((at(v, 0) & 4) !== 0 ? " no-end" : "");
    case "value-keyframes": {
      let keys = "";
      for (let k = 0; k < at(v, 0); k++) {
        const q = 5 + k * 6;
        keys += " " + at(v, q) + ":" + at(v, q + 1);
      }
      return "value-keyframes " + valueName(r.id) + " period " + at(v, 1) + "ms x" + at(v, 2) + " dir " + at(v, 3) + (at(v, 4) === 0 ? "" : " delay " + at(v, 4) + "ms") + keys;
    }
    case "value-stop":
      return "value-stop " + valueName(r.id);
    case "value-release":
      return "value-release " + valueName(r.id);
    case "value-subscribe":
      return "value-subscribe " + valueName(r.id) + (at(v, 0) === 0 ? " off" : " on");
    case "bind":
      return "bind " + g + " " + bindPropName(at(v, 0)) + (at(v, 1) === 0 ? " none" : " <- " + valueName(at(v, 1)));
    case "program":
      return "program " + r.id + " in " + at(v, 0) + " out " + at(v, 1) + " regs " + at(v, 2) + " consts " + at(v, 3) + " code " + at(v, 4);
    case "derive": {
      let ids = "";
      for (let k = 0; k < at(v, 1) + at(v, 2); k++) ids += (k === at(v, 1) ? " ->" : "") + " " + valueName(at(v, 3 + k));
      return "derive program " + at(v, 0) + ids;
    }
    case "gesture":
      return gestureText(g, v);
    case "gesture-ctl":
      return "gesture-ctl " + g + " " + (at(v, 0) === 1 ? "cancel press " + at(v, 1) : at(v, 0) === 2 ? "disarm" : at(v, 0) === 3 ? "arm" : "action " + at(v, 0));
    // path
    case "upload-path":
      return "upload-path p" + r.id + " verbs " + at(v, 0) + " points " + at(v, 1);
    case "release-path":
      return "release-path p" + r.id;
    case "path": {
      if (at(v, 0) === 0) return "path " + g + " none";
      const flags = at(v, 1);
      let dash = "";
      for (let k = 0; k < at(v, 23); k++) dash += (k === 0 ? " dash " : ",") + at(v, 24 + k);
      // a gradient paint is (gradient id << 8 | opacity)
      const paintText = (word: number, grad: boolean): string => grad ? "gradient g" + Math.floor(word / 256) + " opacity " + (word % 256) : hex8(word);
      return "path " + g + " p" + at(v, 0) + ((flags & 4) !== 0 ? " fill " + paintText(at(v, 2), (flags & 64) !== 0) : "") + ((flags & 1) !== 0 ? " evenodd" : "") +
        ((flags & 8) !== 0 ? " stroke " + paintText(at(v, 3), (flags & 128) !== 0) + " w " + at(v, 4) + " cap " + (at(v, 6) & 15) + " join " + (at(v, 6) >> 4) + " miter " + at(v, 5) : "") +
        ((flags & 2) !== 0 ? " non-scaling" : "") + ((flags & KEEP_TRIM) !== 0 ? " keep-trim" : " trim " + at(v, 7) + " " + at(v, 8) + " offset " + at(v, 9)) +
        " m " + at(v, 10) + " " + at(v, 11) + " " + at(v, 12) + " " + at(v, 13) + " " + at(v, 14) + " " + at(v, 15) + dash +
        (at(v, 16) === 0 ? "" : " anim colors" + motionText(v, 17));
    }
    // gradients and clip paths
    case "upload-gradient": {
      const n = at(v, 3);
      let stops = "";
      for (let k = 0; k < n; k++) stops += " " + at(v, 10 + 2 * k) + ":" + hex8(at(v, 11 + 2 * k));
      let p = "";
      for (let k = 4; k < 10; k++) p += (k === 4 ? "" : " ") + at(v, k);
      return "upload-gradient g" + r.id + " " + (at(v, 0) === 2 ? "radial" : "linear") + (at(v, 1) === 0 ? " user" : " bbox") +
        (at(v, 2) === 1 ? " reflect" : at(v, 2) === 2 ? " repeat" : " pad") + " (" + p + ") stops" + stops;
    }
    case "release-gradient":
      return "release-gradient g" + r.id;
    case "clip":
      if (at(v, 0) === 0) return "clip " + g + " none";
      return "clip " + g + " p" + at(v, 0) + ((at(v, 1) & 1) !== 0 ? " evenodd" : "") + " m " + at(v, 2) + " " + at(v, 3) + " " + at(v, 4) + " " + at(v, 5) + " " + at(v, 6) + " " + at(v, 7);
    case "builtin":
      return "builtin " + valueName(r.id) + " = " + (at(v, 0) === 1 ? "springFollow" : at(v, 0) === 2 ? "velocity" : "op " + at(v, 0)) + " " + valueName(at(v, 1)) +
        (at(v, 0) === 1 ? " (" + at(v, 2) + " " + at(v, 3) + " " + at(v, 4) + ")" : "");
  }
  return r.op + " " + g;
}

function kindName(k: number): string {
  return k === 1 ? "View" : k === 2 ? "Text" : k === 5 ? "Icon" : k === 6 ? "Image" : k === 7 ? "Input" : k === 8 ? "TextArea" : k === 10 ? "Path" : k === 11 ? "Svg" : k === 12 ? "Shape" : k === 13 ? "Marker" : String(k);
}

const EVENT_NAMES = ["Click", "PointerEnter", "PointerLeave", "PointerDown", "PointerUp", "PointerMove", "DblClick", "ContextMenu", "Wheel",
  "KeyDown", "KeyUp", "Focus", "Blur", "FocusIn", "FocusOut", "Scroll", "Load", "Error", "PointerCancel"];
function eventName(ev: number): string { return ev >= 0 && ev < EVENT_NAMES.length ? EVENT_NAMES[ev]! : String(ev); }
function quoted(s: NodeTraceArg): string { return "\"" + String(s) + "\""; }

/** One traced node call as a log line (the lines the trace goldens compare). */
function nodeLine(op: string, a: readonly NodeTraceArg[]): string {
  switch (op) {
    case "createElement": return "ui createElement " + a[0] + " " + kindName(a[1] as number);
    case "createText": case "setText": case "setClass": return "ui " + op + " " + a[0] + " " + quoted(a[1]!);
    case "setAttribute": return "ui setAttribute " + a[0] + " " + a[1] + " " + (a[2] === null ? "null" : quoted(a[2]!));
    case "on": case "dispatch": return "ui " + op + " " + a[0] + " " + eventName(a[1] as number);
  }
  let line = "ui " + op;
  for (const x of a) line += " " + String(x);
  return line;
}

/** traceNodeCalls(true): every node call prints one line on stdout (native and Node print the same lines). */
export function traceNodeCalls(on: boolean): void {
  setNodeTrace(on ? (op, args) => console.log(nodeLine(op, args)) : undefined);
}
