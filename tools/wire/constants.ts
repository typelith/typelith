// The numbers that Rust, TypeScript and the native glue of Lapis have to agree on, each written once, and the files that
// `node tools/gen.mjs --only lapis-wire` makes of them.

/** [name, value as written, name in Rust where it differs] */
type Constant = readonly [string, number | string, string?];
const flags = (names: string, prefix = ""): Constant[] => names.split(" ").map((n, i) => [prefix + n, 1 << i]);
const count = (names: string, prefix = "", from = 0): Constant[] => names.split(" ").map((n, i) => [prefix + n, from + i]);

/** Platform input event kinds. IN_BARRIER is no input: TS answers it once it has handled everything before it. */
const INPUT: Constant[] = [["IN_MOVE", 16], ["IN_DOWN", 17], ["IN_UP", 18], ["IN_WHEEL", 19], ["IN_KEYDOWN", 20], ["IN_KEYUP", 21], ["IN_CANCEL", 23],
  ["IN_BARRIER", 29], ["IN_GESTURE", 30], ["IN_CLOSE", 31]];
const MODIFIERS: Constant[] = [["LITH_MOD_SHIFT", 1, "SHIFT"], ["LITH_MOD_CTRL", 2, "CONTROL"], ["LITH_MOD_ALT", 4, "ALT"], ["LITH_MOD_META", 8, "META"]];
/**
 * Above the modifier bits of a key record. PLATFORM: the platform's text input handled the key; ASK: TS answers whether it prevents the
 * default; DEFAULT_ONLY: only the default action of a press that TS has seen; LET_GO: a release made up for a key that was down when the
 * window lost the keyboard, which activates nothing.
 */
const DISPATCH: Constant[] = [["KEY_PLATFORM", "0x100"], ["KEY_ASK", "0x200"], ["KEY_COMPOSING", "0x400"], ["KEY_DEFAULT_ONLY", "0x800"], ["KEY_LET_GO", "0x1000"]];
/** What the glue says about a key to `lith_edit_route` */
const ATTRIBUTES: Constant[] = [["KF_PRINTABLE", 1, "KEY_PRINTABLE"], ["KF_SHIFT", 2, "KEY_SHIFT"], ["KF_NON_TEXT", 4, "MOD_NON_TEXT"], ["KF_WORD", 8, "MOD_WORD"],
  ["KF_SHORTCUT", 16, "MOD_SHORTCUT"], ["KF_FN", 32, "KEY_FN"], ["KF_IME", 64, "KEY_IME_SOURCE"], ["KF_QUEUED", 128, "KEY_QUEUED"]];
/** Where a key goes: to TS, to the input method, to TS first; from ROUTE_COMMAND on one of the editing commands */
const ROUTES: Constant[] = [["ROUTE_TS", 0], ["ROUTE_IME", 1], ["ROUTE_ASK_TS", 2], ["ROUTE_COMMAND", 16], ["ROUTE_COMMAND_COUNT", 6]];
const END_KEY: Constant[] = count("NONE HANDLED UNHANDLED", "LITH_END_KEY_").map(([n, v]) => [n, v, n.slice(5)]);
const MENU = flags("CUT COPY PASTE SELECT_ALL FIELD UNDO REDO", "MENU_");
const INGRESS: Constant[] = count("MOUSE_DOWN MOUSE_UP MOUSE_MOVE WHEEL_DISCRETE WHEEL_TRACKPAD MAGNIFY KEY", "LITH_INGRESS_", 1).map(([n, v]) => [n, v, n.slice(5)]);

/** What the other sources of the step have: the named keys and the CSS cursors, in the order of their numbers */
export interface WireInputs { readonly keys: readonly string[]; readonly cursors: readonly string[] }

/** The C header, one enum a group */
const header = (cursors: readonly string[]): readonly (readonly [string, readonly Constant[]])[] => [
  ["Platform input event kinds", INPUT],
  ["Barrier query IDs (the id of an IN_BARRIER)", count("DEFAULT CONTEXT_MENU", "LITH_BARRIER_")],
  ["Key modifier flags", MODIFIERS],
  ["High-bit key dispatch flags in seq", DISPATCH],
  ["Key attribute flags for lith_edit_route", ATTRIBUTES],
  ["Key route outcomes and lith_edit_end_key results", [...ROUTES, ...END_KEY]],
  ["Edit menu state flags", MENU],
  ["IME marked-text clause styles", count("RAW TARGET_CONVERTED CONVERTED", "LITH_CLAUSE_")],
  ["DOM mouse button indices", count("PRIMARY AUXILIARY SECONDARY BACK FORWARD COUNT", "LITH_BTN_")],
  ["Wheel stream phases", count("DISCRETE BEGIN UPDATE END MOMENTUM MOMENTUM_END CANCEL", "LITH_WHEEL_")],
  ["Surface chrome flags and window open error codes", [...flags("RESIZABLE TRANSPARENT_TITLEBAR", "LITH_CHROME_"),
    ...count("NOT_MAIN_THREAD NO_METAL NO_DISPLAY WINDOW_ALLOC NO_METAL_LAYER EMPTY_SIZE", "LITH_OPEN_ERR_", 1), ["LITH_MAX_DRAWABLE_DIM", 16384]]],
  ["OS-tester native ingress event tags", INGRESS],
  ["CSS cursor indices (crates/lapis/style-fields.json)", count(cursors.map((n) => n.toUpperCase().replaceAll("-", "_")).join(" "), "LITH_CURSOR_")],
];

/** GestureFlag of BindGesture */
const GESTURE: readonly (readonly [string, number, string])[] = [
  ["AxisX", 1, "Drag horizontally (AxisX | AxisY = free drag)"], ["AxisY", 2, ""], ["DirectionLock", 4, "Lock to the main direction after the threshold"],
  ["Momentum", 8, "Momentum decay after release (friction); out of bounds, or momentum that would overshoot, springs back to the edge with the release spring"],
  ["SnapToOrigin", 16, "Spring back to 0 with the release spring after release"], ["Elastic", 32, "Displacement out of bounds is multiplied by elastic; without this bit bounds are hard"],
  ["Disarmed", 64, 'Created disabled (dragListener={false}); GestureCtl Arm enables it'], ["Drawer", 128, "Explicit cooperation with a nested vertical scroller."],
  ["HapticOnStart", 256, "Opt in to a single impact at recognition, on the compositor thread (T0)."],
];

/** The instruction set of the expression engine (crates/lapis/src/vm.rs); the opcodes are numbered from 1 in this order */
const OPS: readonly (string | readonly [string, string])[] = [
  "Add", "Sub", "Mul", "Div", "Neg", ["Mod", "JS %"], ["Pow", "JS **"], "Lt", "Le", "Gt", "Ge", "Eq", "Ne", "Not",
  ["And", "Returns the operand itself (JS &&)"], "Or", ["Select", "a ? b : c"], "Abs", "Floor", "Ceil", "Round", "Trunc", "Sign", "Fround", "Sqrt", "Cbrt",
  "Exp", "Expm1", "Log", "Log1p", "Log2", "Log10", "Sin", "Cos", "Tan", "Asin", "Acos", "Atan", "Sinh", "Cosh", "Tanh", "Asinh", "Acosh", "Atanh",
  "Atan2", "Hypot", "Min", "Max", "Band", "Bor", "Bxor", "Bnot", "Shl", "Shr", "Ushr", "Clz32", "Imul",
  ["Clamp", "min(max(a, b), c)"], ["Mix", "a + (b - a) * c"],
  ["Interp", "a = x, b = table [n, flags, x0..x(n-1), y0..y(n-1)] in the constant pool (flags bit 0 clamps the left end, bit 1 the right)"],
  ["MixColor", "Premultiplied-alpha OKLab interpolation (color.rs)"], ["Out", "dst = output number, a = value"],
];
const VM_MAGIC = "0x4c560001";
const LIMITS = [["MAX_CODE", 256], ["MAX_CONST", 128], ["MAX_REGS", 128], ["MAX_IN", 16], ["MAX_OUT", 8]] as const;

const banner = "// AUTO-GENERATED from tools/wire/constants.ts (`node tools/gen.mjs --only lapis-wire`). DO NOT EDIT.\n";
const rust = (groups: readonly (readonly [string, readonly Constant[]])[]) => banner + groups.map(([visibility, list]) =>
  list.map(([name, value, other]) => `${visibility} const ${other ?? name}: u32 = ${value};\n`).join("")).join("");
const doc = (text: string, indent: string) => text && `${indent}/// ${text}\n`;
const rustModule = (name: string, members: readonly (readonly [string, number, string])[]) =>
  `pub mod ${name} {\n${members.map(([n, v, d]) => `${doc(d, "    ")}    pub const ${n}: u32 = ${v};\n`).join("")}}\n`;

export function lapisWireFiles({ keys: named, cursors }: WireInputs): Map<string, string> {
  const ops = OPS.map((op, i) => typeof op === "string" ? [op, i + 1, ""] as const : [op[0], i + 1, op[1]] as const);
  const c = "#pragma once\n" + header(cursors).map(([comment, list]) =>
    `\n// ${comment}\nenum {\n${list.map(([name, value]) => `  ${name} = ${value},\n`).join("")}};\n`).join("");
  const keys = banner + DISPATCH.map(([name, value]) => `export const ${name} = ${value};\n`).join("");
  const gesture = banner + `export const GestureFlag = { ${GESTURE.map(([n, v]) => `${n}: ${v}`).join(", ")} } as const;\n`;
  const opsTs = banner + `export const VM_MAGIC = ${VM_MAGIC};\n` + LIMITS.map(([n, v]) => `export const ${n} = ${v};\n`).join("")
    + `export const OP = {\n${ops.map(([n, v]) => `  ${n}: ${v},\n`).join("")}} as const;\n`;
  return new Map([
    ["crates/lapis-host/native/lith_wire.gen.h", banner + c],
    ["crates/lapis-host/src/keys_wire.gen.rs", rust([["pub", INPUT], ["pub(crate)", [...MODIFIERS, ...DISPATCH]]])],
    ["crates/lapis-host/src/text_edit_wire.gen.rs", rust([["pub", [...ATTRIBUTES, ...ROUTES]]])],
    ["crates/lapis-host/src/os_tester_wire.gen.rs", rust([["pub", INGRESS]])],
    ["crates/lapis-edit/src/surface_wire.gen.rs", rust([["pub", [...MENU, ...END_KEY]]])],
    ["crates/lapis/src/wire_tables.gen.rs", banner + `pub const VM_MAGIC: u32 = ${Number(VM_MAGIC)};\n` + LIMITS.map(([n, v]) => `pub const VM_${n}: u32 = ${v};\n`).join("")
      + rustModule("VmOp", [...ops, ["Count", ops.length + 1, ""]]) + rustModule("GestureFlag", GESTURE)],
    ["packages/lapis/src/host/input/key-flags.gen.ts", keys],
    ["packages/compiler/src/driver/inspector/key-flags.gen.ts", keys],
    ["packages/compiler/src/driver/inspector/key-names.gen.ts", banner + `export const namedKeys: readonly string[] = ${JSON.stringify(named)};\n`],
    ["packages/lapis/src/interaction/gesture-flag.gen.ts", gesture],
    ["packages/lapis/src/motion/ops.gen.ts", opsTs],
    ["packages/lapis-compiler/src/cfn/ops.gen.ts", opsTs],
  ]);
}
