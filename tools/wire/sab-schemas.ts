// Declarative Single Source of Truth for all `lith::sab` SharedArrayBuffer protocols and cross-language SAB enums/flags.
// Pure erasable TypeScript: zero regex, zero host side effects, zero runtime dependencies.

export type SabScalar = "u32" | "f32" | "f64" | "bool" | "handle";
export type SabElement = "u8" | "u32" | "f64" | "i64";
export type SabDirection = "RustToTypeScript" | "TypeScriptToRust" | "TypeScriptToRustSlot";

export interface SabFieldSpec { readonly name: string; readonly rustName?: string; readonly scalar: SabScalar }
export interface SabRowSchema {
  readonly name: string; readonly fields: readonly SabFieldSpec[];
  readonly reprC?: boolean; readonly derives?: readonly string[]; readonly allowNonSnakeCase?: boolean;
}
export type SabSectionBodySpec =
  | { readonly kind: "fixed"; readonly element: SabElement }
  | { readonly kind: "pool" }
  | { readonly kind: "rows"; readonly row: SabRowSchema; readonly rustRowPath?: string };
export interface SabChannelSectionSpec { readonly name: string; readonly body: SabSectionBodySpec }
export interface SabChannelSchema {
  readonly kind: "channel"; readonly name: string; readonly magic: string; readonly major?: number;
  readonly direction: SabDirection; readonly control?: boolean; readonly header: readonly string[];
  readonly sections: readonly SabChannelSectionSpec[]; readonly ts: string; readonly derives?: readonly string[];
}
export interface SabMirrorSchema {
  readonly kind: "mirror"; readonly name: string; readonly major?: number;
  readonly fields: readonly SabFieldSpec[]; readonly ts: string; readonly derives?: readonly string[];
}
export interface SabPagesTableSpec { readonly name: string; readonly row: SabRowSchema; readonly rustRowPath?: string }
export interface SabPagesSchema {
  readonly kind: "pages"; readonly name: string; readonly major?: number; readonly pageRows: number;
  readonly control: readonly SabFieldSpec[]; readonly tables: readonly SabPagesTableSpec[];
  readonly ts: string; readonly privateFields?: boolean;
}
export type SabDefinition = SabChannelSchema | SabMirrorSchema | SabPagesSchema;
export interface SabEnumVariant { readonly name: string; readonly value: number }
export interface SabEnumSchema {
  readonly name: string; readonly kind: "enumeration" | "flags"; readonly ts: string;
  readonly tsSyntax: "const-enum" | "erasable"; readonly rustRepr: "u32" | "u8";
  readonly rustScreamingConsts?: boolean; readonly derives?: readonly string[];
  readonly variants: readonly SabEnumVariant[];
}
export interface SabRustModuleSpec {
  readonly path: string; readonly sabCratePath: string;
  readonly rows: readonly SabRowSchema[]; readonly definitions: readonly SabDefinition[]; readonly enums: readonly SabEnumSchema[];
}

const f = (name: string, scalar: SabScalar, rustName?: string): SabFieldSpec =>
  rustName === undefined ? { name, scalar } : { name, rustName, scalar };
const fixed = (name: string, element: SabElement): SabChannelSectionSpec => ({ name, body: { kind: "fixed", element } });
const pool = (name: string): SabChannelSectionSpec => ({ name, body: { kind: "pool" } });
const rows = (name: string, row: SabRowSchema, rustRowPath?: string): SabChannelSectionSpec =>
  ({ name, body: rustRowPath === undefined ? { kind: "rows", row } : { kind: "rows", row, rustRowPath } });
const vs = (pairs: readonly (readonly [string, number])[]): readonly SabEnumVariant[] =>
  pairs.map(([name, value]) => ({ name, value }));

const COPY_ROW = ["Clone", "Copy", "Debug", "Default"] as const;
const COPY_EQ = ["Clone", "Copy", "Debug", "PartialEq", "Eq"] as const;
const DEF_DBG = ["Default", "Debug"] as const;

// ---- 1. Row Schemas ----

export const UiEventRow: SabRowSchema = {
  name: "UiEvent", derives: ["Clone", "Copy", "Debug", "Default", "PartialEq"],
  fields: [
    f("a", "f64"), f("b", "f64"), f("target", "handle"), f("ticket", "handle"),
    f("kind", "u32"), f("frame", "u32"), f("sequence", "u32"), f("reserved", "u32"),
    f("pressure", "f32"), f("radius", "f32"), f("buttons", "u32"), f("modifiers", "u32"),
    f("pointer", "u32"), f("device", "u32"),
  ],
};
export const NodeReferenceRow: SabRowSchema = { name: "NodeReference", derives: COPY_ROW, fields: [f("node", "handle")] };
export const OperationRow: SabRowSchema = {
  name: "Operation", derives: COPY_ROW,
  fields: [f("kind", "u32"), f("target", "u32"), f("argument", "u32"), f("auxiliary", "u32")],
};
export const StyleValueRow: SabRowSchema = {
  name: "StyleValue", derives: COPY_ROW, fields: [f("property", "u32"), f("mode", "u32"), f("value", "f64")],
};
export const SemanticsRowSchema: SabRowSchema = {
  name: "SemanticsRow", derives: COPY_ROW, fields: [f("kind", "u32"), f("auxiliary", "u32"), f("value", "f64")],
};
export const EditCommandRow: SabRowSchema = {
  name: "EditCommand", derives: COPY_ROW,
  fields: [
    f("target", "f64"), f("base_revision", "f64"), f("anchor", "f64"), f("head", "f64"),
    f("start", "f64"), f("end", "f64"), f("kind", "u32"), f("flags", "u32"), f("key", "u32"), f("value", "u32"),
  ],
};
export const ExitLeaseRow: SabRowSchema = {
  name: "ExitLease", derives: COPY_ROW, fields: [f("node", "u32"), f("ticket", "u32"), f("pop", "u32"), f("reserved", "u32")],
};
export const PaletteRangeRow: SabRowSchema = {
  name: "PaletteRange", derives: COPY_ROW, fields: [f("node", "u32"), f("offset", "u32"), f("count", "u32"), f("reserved", "u32")],
};
export const EditBatchRow: SabRowSchema = {
  name: "EditBatch", derives: DEF_DBG,
  fields: [
    f("sid", "f64"), f("from_rev", "f64"), f("to_rev", "f64"), f("anchor", "f64"), f("head", "f64"),
    f("composing", "f64"), f("start", "u32"), f("end", "u32"), f("marked_start", "u32"), f("marked_end", "u32"),
  ],
};
export const EditAckRow: SabRowSchema = {
  name: "EditAck", derives: DEF_DBG, fields: [f("base_rev", "f64"), f("rev", "f64"), f("status", "u32"), f("reserved", "u32")],
};
export const EditMutationRow: SabRowSchema = {
  name: "EditMutation", derives: DEF_DBG,
  fields: [
    f("leaf", "f64"), f("rev", "f64"), f("seq", "u32"), f("start", "u32"), f("end", "u32"), f("text", "u32"),
    f("composition", "u32"), f("origin", "u32"), f("input_type", "u32"), f("anchor", "u32"), f("focus", "u32"),
    f("marked_start", "u32"), f("marked_end", "u32"), f("reserved", "u32"),
  ],
};
export const EditIntentRow: SabRowSchema = {
  name: "EditIntent", derives: DEF_DBG,
  fields: [
    f("anchor", "f64"), f("head", "f64"), f("start", "u32"), f("end", "u32"), f("seq", "u32"), f("kind", "u32"),
    f("name", "u32"), f("data", "u32"), f("mods", "u32"), f("items", "u32"),
  ],
};
export const EditTransferRow: SabRowSchema = { name: "EditTransfer", derives: DEF_DBG, fields: [f("mime", "u32"), f("data", "u32")] };
export const ValuePresentedRow: SabRowSchema = {
  name: "ValuePresented", reprC: true, derives: ["Clone", "Copy", "Default", "Debug"],
  fields: [
    f("value_id", "u32", "vid"), f("flags", "u32"), f("sequence", "u32", "seq"),
    f("reserved", "u32"), f("value", "f64"), f("velocity", "f64"),
  ],
};
export const PresentedRow: SabRowSchema = {
  name: "Presented", reprC: true, allowNonSnakeCase: true, derives: ["Clone", "Copy", "Default", "Debug"],
  fields: [
    f("id", "u32"), f("flags", "u32"), f("x", "f32"), f("y", "f32"),
    f("width", "f32", "w"), f("height", "f32", "h"), f("scale_x", "f32", "scaleX"), f("scale_y", "f32", "scaleY"),
    f("opacity", "f32"), f("scroll_x", "f32", "scrollX"), f("scroll_y", "f32", "scrollY"), f("reserved", "u32"),
  ],
};

// ---- 2. Channels & Mirrors ----

export const WindowMetricsMirror: SabMirrorSchema = {
  kind: "mirror", name: "WindowMetrics", ts: "packages/lapis/src/protocol/window-metrics.gen.ts",
  derives: ["Clone", "Copy", "Debug", "Default", "PartialEq"],
  fields: [
    f("inner_width", "f64"), f("inner_height", "f64"), f("device_pixel_ratio", "f64"), f("max_fps", "f64"),
    f("safe_area_top", "f64"), f("safe_area_right", "f64"), f("safe_area_bottom", "f64"), f("safe_area_left", "f64"),
    f("keyboard_height", "f64"), f("keyboard_duration_ms", "f64"), f("keyboard_curve", "f64"), f("font_scale", "f64"),
    f("dark", "bool"), f("high_contrast", "bool"), f("reduced_motion", "bool"), f("active", "bool"),
    f("primary_pointer", "u32"), f("can_hover", "bool"), f("state", "u32"),
    f("title_bar_left", "f64"), f("title_bar_height", "f64"),
  ],
};

export const UiEventsChannel: SabChannelSchema = {
  kind: "channel", name: "UiEvents", magic: "LEVT", direction: "RustToTypeScript", control: true,
  ts: "packages/lapis/src/host/protocol/ui-events.gen.ts", derives: ["Debug", "Default"],
  header: ["flags"], sections: [rows("events", UiEventRow)],
};

export const UiCommitChannel: SabChannelSchema = {
  kind: "channel", name: "UiCommit", magic: "LUI3", major: 2, direction: "TypeScriptToRustSlot", control: true,
  ts: "packages/lapis/src/host/protocol/ui-commit.gen.ts", derives: ["Debug", "Default"],
  header: ["transaction", "chunk", "last", "open"],
  sections: [
    rows("handles", NodeReferenceRow), rows("operations", OperationRow), rows("styles", StyleValueRow),
    rows("semantics", SemanticsRowSchema), rows("edit_commands", EditCommandRow), pool("strings"),
    rows("exit_leases", ExitLeaseRow), rows("palettes", PaletteRangeRow), fixed("palette_values", "f64"),
  ],
};

export const EditEventsChannel: SabChannelSchema = {
  kind: "channel", name: "EditEvents", magic: "LEDE", direction: "RustToTypeScript", control: true,
  ts: "packages/lapis/src/host/protocol/edit-events.gen.ts", derives: DEF_DBG, header: [],
  sections: [
    rows("batches", EditBatchRow), rows("acknowledgments", EditAckRow), rows("mutations", EditMutationRow),
    rows("intents", EditIntentRow), rows("transfers", EditTransferRow), pool("strings"), fixed("results", "f64"),
  ],
};

export const PresentedPages: SabPagesSchema = {
  kind: "pages", name: "Presented", pageRows: 4096, ts: "packages/lapis/src/host/protocol/presented.gen.ts",
  privateFields: true,
  control: [f("scene_sequence_low", "u32"), f("scene_sequence_high", "u32")],
  tables: [
    { name: "nodes", row: PresentedRow, rustRowPath: "crate::wire::Presented" },
    { name: "values", row: ValuePresentedRow, rustRowPath: "crate::wire::ValuePresented" },
  ],
};

export const SqlRowBatchChannel: SabChannelSchema = {
  kind: "channel", name: "SqlRowBatch", magic: "LDB1", direction: "RustToTypeScript", control: false,
  ts: "packages/db/src/wire/sql-row-batch.gen.ts", header: ["rows", "columns", "done", "generation"],
  sections: [
    fixed("column_kinds", "u8"), fixed("null_bitmap", "u32"), fixed("cell_tags", "u8"),
    fixed("numbers", "f64"), fixed("wide_integers", "i64"), pool("strings"), pool("blobs"),
  ],
};

export const SqlParametersChannel: SabChannelSchema = {
  kind: "channel", name: "SqlParameters", magic: "BND1", direction: "TypeScriptToRust", control: true,
  ts: "packages/db/src/wire/sql-parameters.gen.ts", header: [],
  sections: [fixed("value_tags", "u8"), pool("values")],
};

// ---- 3. Cross-Language SAB Enumerations & Flags ----

export const OperationKindEnum: SabEnumSchema = {
  name: "OperationKind", kind: "enumeration", ts: "packages/lapis/src/host/protocol/ui-commit.gen.ts",
  tsSyntax: "erasable", rustRepr: "u32", derives: COPY_EQ,
  variants: vs([["Insert", 1], ["EventMask", 2], ["Text", 3], ["Style", 4]]),
};
export const SemanticsKindEnum: SabEnumSchema = {
  name: "SemanticsKind", kind: "enumeration", ts: "packages/lapis/src/host/protocol/ui-commit.gen.ts",
  tsSyntax: "erasable", rustRepr: "u32", derives: COPY_EQ,
  variants: vs([
    ["Begin", 1], ["Focus", 2], ["Removed", 3], ["Record", 4], ["Name", 5], ["Description", 6], ["Value", 7],
    ["Placeholder", 8], ["KeyShortcuts", 9], ["RoleDescription", 10], ["AuthorId", 11], ["Flags", 12], ["Checked", 13],
    ["Pressed", 14], ["Level", 15], ["PositionInSet", 16], ["SetSize", 17], ["ValueNow", 18], ["ValueMin", 19],
    ["ValueMax", 20], ["Current", 21], ["Orientation", 22], ["HasPopup", 23], ["Actions", 24], ["Controls", 25],
    ["DescribedBy", 26], ["Details", 27], ["ErrorMessage", 28], ["ActiveDescendant", 29], ["Children", 30],
  ]),
};
export const EditKindEnum: SabEnumSchema = {
  name: "EditKind", kind: "enumeration", ts: "packages/lapis/src/host/protocol/ui-commit.gen.ts",
  tsSyntax: "erasable", rustRepr: "u32", derives: COPY_EQ,
  variants: vs([
    ["FilterRules", 1], ["Filter", 2], ["KeyboardTraits", 3], ["Attribute", 4], ["Open", 5], ["Close", 6],
    ["Focus", 7], ["PairRules", 8], ["KeyBindings", 9], ["Commit", 10], ["Select", 11], ["Attach", 12], ["Detach", 13],
    ["Value", 14], ["Snapshot", 15], ["Acknowledge", 16], ["Pointer", 17], ["Key", 18], ["Ime", 19], ["Transfer", 20],
    ["Item", 21], ["History", 22], ["PairsEnabled", 23], ["Atomic", 24], ["IntentMode", 25], ["Clipboard", 26],
    ["Tick", 27], ["Platform", 28], ["Listeners", 29], ["Reply", 30], ["Accessibility", 31], ["Resigned", 32],
    ["Changed", 33], ["Display", 34], ["Appearance", 35], ["Geometry", 36], ["Counters", 37], ["Latency", 38], ["Busy", 39],
  ]),
};
export const OpenKindEnum: SabEnumSchema = {
  name: "OpenKind", kind: "enumeration", ts: "packages/lapis/src/host/protocol/ui-commit.gen.ts",
  tsSyntax: "erasable", rustRepr: "u32", derives: COPY_EQ,
  variants: vs([["Document", 0], ["Field", 1], ["ReadOnlyDocument", 2]]),
};
export const UiEventFlagsEnum: SabEnumSchema = {
  name: "UiEventFlags", kind: "flags", ts: "packages/lapis/src/host/protocol/ui-events.gen.ts",
  tsSyntax: "erasable", rustRepr: "u32", variants: vs([["HasEditEvents", 1]]),
};
export const SqlValueTagEnum: SabEnumSchema = {
  name: "SqlValueTag", kind: "enumeration", ts: "packages/db/src/wire/sql-row-batch.gen.ts",
  tsSyntax: "erasable", rustRepr: "u8", rustScreamingConsts: true, derives: COPY_EQ,
  variants: vs([
    ["Null", 0], ["Integer", 1], ["Int64", 2], ["Real", 3], ["Text", 4],
    ["Blob", 5], ["Mixed", 6], ["Bool", 7], ["Date", 8],
  ]),
};

export const SAB_DEFINITIONS: readonly SabDefinition[] = [
  WindowMetricsMirror, UiEventsChannel, UiCommitChannel, EditEventsChannel,
  PresentedPages, SqlRowBatchChannel, SqlParametersChannel,
];
export const SAB_ENUMS: readonly SabEnumSchema[] = [
  OperationKindEnum, SemanticsKindEnum, EditKindEnum, OpenKindEnum, UiEventFlagsEnum, SqlValueTagEnum,
];
export const SAB_RUST_MODULES: readonly SabRustModuleSpec[] = [
  { path: "crates/lapis/src/bindings/managed/window_metrics.gen.rs", sabCratePath: "lith_core::sab", rows: [], definitions: [WindowMetricsMirror], enums: [] },
  {
    path: "crates/lapis/src/segments/protocol.gen.rs", sabCratePath: "lith_core::sab",
    rows: [
      UiEventRow, NodeReferenceRow, OperationRow, StyleValueRow, SemanticsRowSchema, EditCommandRow,
      ExitLeaseRow, PaletteRangeRow, EditBatchRow, EditAckRow, EditMutationRow, EditIntentRow, EditTransferRow,
    ],
    definitions: [UiEventsChannel, UiCommitChannel, EditEventsChannel],
    enums: [OperationKindEnum, SemanticsKindEnum, EditKindEnum, OpenKindEnum, UiEventFlagsEnum],
  },
  { path: "crates/lapis/src/wire_sab.gen.rs", sabCratePath: "lith_core::sab", rows: [ValuePresentedRow, PresentedRow], definitions: [], enums: [] },
  { path: "crates/lapis/src/transport/presented.gen.rs", sabCratePath: "lith_core::sab", rows: [], definitions: [PresentedPages], enums: [] },
  { path: "crates/lith-db/src/batch_wire.gen.rs", sabCratePath: "lith::sab", rows: [], definitions: [SqlRowBatchChannel], enums: [SqlValueTagEnum] },
  { path: "crates/lith-db/src/bind_wire.gen.rs", sabCratePath: "lith::sab", rows: [], definitions: [SqlParametersChannel], enums: [] },
];
