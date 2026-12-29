// AUTO-GENERATED from tools/wire/sab-schemas.ts (UiCommit, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { BytePool, HANDLE_HIGH_MULT, openSabPacket, writeSabSlotPacket, type SabSectionSpec, type SabSlotPoolInput } from "../../sab-wire.gen.js";
export { BytePool };

export const UI_COMMIT_MAGIC = 0x3349554c;
export const UI_COMMIT_VERSION = 0x00025e41;
export const UI_COMMIT_HEADER_BYTES = 176;

export interface UiCommitSections {
  readonly transaction: number;
  readonly chunk: number;
  readonly last: number;
  readonly open: number;
  readonly handles: readonly number[];
  readonly operations: readonly number[];
  readonly styles: readonly number[];
  readonly semantics: readonly number[];
  readonly editCommands: readonly number[];
  readonly strings: SabSlotPoolInput;
  readonly exitLeases: readonly number[];
  readonly palettes: readonly number[];
  readonly paletteValues: Float64Array;
}

/** Write one UiCommit packet into the slot of `buffer` and leave it READY. Throws when the slot is busy or the packet does not fit. */
export function writeUiCommit(buffer: SharedArrayBuffer, input: UiCommitSections): void {
  writeSabSlotPacket(buffer, "UiCommit", UI_COMMIT_MAGIC, UI_COMMIT_VERSION, () => ({
    header: [input.transaction, input.chunk, input.last, input.open],
    sections: [
      { kind: "rows", rowWords: 2, words: input.handles },
      { kind: "rows", rowWords: 4, words: input.operations },
      { kind: "rows", rowWords: 4, words: input.styles },
      { kind: "rows", rowWords: 4, words: input.semantics },
      { kind: "rows", rowWords: 16, words: input.editCommands },
      { kind: "pool", name: "strings", pool: input.strings },
      { kind: "rows", rowWords: 4, words: input.exitLeases },
      { kind: "rows", rowWords: 4, words: input.palettes },
      { kind: "f64", data: input.paletteValues },
    ],
  }));
}

/** 2-word rows, read in place (lith::sab rows section). */
export class HandlesSection {
  readonly length: number;
  readonly #words: Uint32Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 2);
  }
  node(i: number): number { return this.#words[i * 2 + 0]! + HANDLE_HIGH_MULT * this.#words[i * 2 + 1]!; }
}

/** 4-word rows, read in place (lith::sab rows section). */
export class OperationsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 4);
  }
  kind(i: number): number { return this.#words[i * 4 + 0]!; }
  target(i: number): number { return this.#words[i * 4 + 1]!; }
  argument(i: number): number { return this.#words[i * 4 + 2]!; }
  auxiliary(i: number): number { return this.#words[i * 4 + 3]!; }
}

/** 4-word rows, read in place (lith::sab rows section). */
export class StylesSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 4);
    this.#numbers = new Float64Array(buffer, at, count * 2);
  }
  property(i: number): number { return this.#words[i * 4 + 0]!; }
  mode(i: number): number { return this.#words[i * 4 + 1]!; }
  value(i: number): number { return this.#numbers[i * 2 + 1]!; }
}

/** 4-word rows, read in place (lith::sab rows section). */
export class SemanticsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 4);
    this.#numbers = new Float64Array(buffer, at, count * 2);
  }
  kind(i: number): number { return this.#words[i * 4 + 0]!; }
  auxiliary(i: number): number { return this.#words[i * 4 + 1]!; }
  value(i: number): number { return this.#numbers[i * 2 + 1]!; }
}

/** 16-word rows, read in place (lith::sab rows section). */
export class EditCommandsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 16);
    this.#numbers = new Float64Array(buffer, at, count * 8);
  }
  target(i: number): number { return this.#numbers[i * 8 + 0]!; }
  baseRevision(i: number): number { return this.#numbers[i * 8 + 1]!; }
  anchor(i: number): number { return this.#numbers[i * 8 + 2]!; }
  head(i: number): number { return this.#numbers[i * 8 + 3]!; }
  start(i: number): number { return this.#numbers[i * 8 + 4]!; }
  end(i: number): number { return this.#numbers[i * 8 + 5]!; }
  kind(i: number): number { return this.#words[i * 16 + 12]!; }
  flags(i: number): number { return this.#words[i * 16 + 13]!; }
  key(i: number): number { return this.#words[i * 16 + 14]!; }
  value(i: number): number { return this.#words[i * 16 + 15]!; }
}

/** 4-word rows, read in place (lith::sab rows section). */
export class ExitLeasesSection {
  readonly length: number;
  readonly #words: Uint32Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 4);
  }
  node(i: number): number { return this.#words[i * 4 + 0]!; }
  ticket(i: number): number { return this.#words[i * 4 + 1]!; }
  pop(i: number): number { return this.#words[i * 4 + 2]!; }
  reserved(i: number): number { return this.#words[i * 4 + 3]!; }
}

/** 4-word rows, read in place (lith::sab rows section). */
export class PalettesSection {
  readonly length: number;
  readonly #words: Uint32Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 4);
  }
  node(i: number): number { return this.#words[i * 4 + 0]!; }
  offset(i: number): number { return this.#words[i * 4 + 1]!; }
  count(i: number): number { return this.#words[i * 4 + 2]!; }
  reserved(i: number): number { return this.#words[i * 4 + 3]!; }
}

const UI_COMMIT_SECTIONS: readonly SabSectionSpec[] = [
  { name: "handles", stride: 8 },
  { name: "operations", stride: 16 },
  { name: "styles", stride: 16 },
  { name: "semantics", stride: 16 },
  { name: "edit_commands", stride: 64 },
  { name: "strings", stride: 0 },
  { name: "exit_leases", stride: 16 },
  { name: "palettes", stride: 16 },
  { name: "palette_values", stride: 8 },
];

/** One validated UiCommit packet, read in place. Throws a RangeError on a wrong magic, version or directory. */
export class UiCommitReader {
  readonly transaction: number;
  readonly chunk: number;
  readonly last: number;
  readonly open: number;
  readonly handles: HandlesSection;
  readonly operations: OperationsSection;
  readonly styles: StylesSection;
  readonly semantics: SemanticsSection;
  readonly editCommands: EditCommandsSection;
  readonly strings: BytePool;
  readonly exitLeases: ExitLeasesSection;
  readonly palettes: PalettesSection;
  readonly paletteValues: Float64Array;
  constructor(buffer: ArrayBufferLike, base: number = 64) {
    const packet = openSabPacket(buffer, base, "UiCommit", UI_COMMIT_MAGIC, UI_COMMIT_VERSION, UI_COMMIT_SECTIONS);
    this.transaction = packet.headerWord(0);
    this.chunk = packet.headerWord(1);
    this.last = packet.headerWord(2);
    this.open = packet.headerWord(3);
    this.handles = new HandlesSection(buffer, packet.rowsAt(0), packet.rowsCount(0));
    this.operations = new OperationsSection(buffer, packet.rowsAt(1), packet.rowsCount(1));
    this.styles = new StylesSection(buffer, packet.rowsAt(2), packet.rowsCount(2));
    this.semantics = new SemanticsSection(buffer, packet.rowsAt(3), packet.rowsCount(3));
    this.editCommands = new EditCommandsSection(buffer, packet.rowsAt(4), packet.rowsCount(4));
    this.strings = packet.pool(5);
    this.exitLeases = new ExitLeasesSection(buffer, packet.rowsAt(6), packet.rowsCount(6));
    this.palettes = new PalettesSection(buffer, packet.rowsAt(7), packet.rowsCount(7));
    this.paletteValues = packet.fixedF64(8);
  }
}

/** lith::sab enumeration `EditKind` (tools/wire/sab-schemas.ts). */
export const EditKind = {
  FilterRules: 1,
  Filter: 2,
  KeyboardTraits: 3,
  Attribute: 4,
  Open: 5,
  Close: 6,
  Focus: 7,
  PairRules: 8,
  KeyBindings: 9,
  Commit: 10,
  Select: 11,
  Attach: 12,
  Detach: 13,
  Value: 14,
  Snapshot: 15,
  Acknowledge: 16,
  Pointer: 17,
  Key: 18,
  Ime: 19,
  Transfer: 20,
  Item: 21,
  History: 22,
  PairsEnabled: 23,
  Atomic: 24,
  IntentMode: 25,
  Clipboard: 26,
  Tick: 27,
  Platform: 28,
  Listeners: 29,
  Reply: 30,
  Accessibility: 31,
  Resigned: 32,
  Changed: 33,
  Display: 34,
  Appearance: 35,
  Geometry: 36,
  Counters: 37,
  Latency: 38,
  Busy: 39,
} as const;
export type EditKind = (typeof EditKind)[keyof typeof EditKind];

/** lith::sab enumeration `OpenKind` (tools/wire/sab-schemas.ts). */
export const OpenKind = {
  Document: 0,
  Field: 1,
  ReadOnlyDocument: 2,
} as const;
export type OpenKind = (typeof OpenKind)[keyof typeof OpenKind];

/** lith::sab enumeration `OperationKind` (tools/wire/sab-schemas.ts). */
export const OperationKind = {
  Insert: 1,
  EventMask: 2,
  Text: 3,
  Style: 4,
} as const;
export type OperationKind = (typeof OperationKind)[keyof typeof OperationKind];

/** lith::sab enumeration `SemanticsKind` (tools/wire/sab-schemas.ts). */
export const SemanticsKind = {
  Begin: 1,
  Focus: 2,
  Removed: 3,
  Record: 4,
  Name: 5,
  Description: 6,
  Value: 7,
  Placeholder: 8,
  KeyShortcuts: 9,
  RoleDescription: 10,
  AuthorId: 11,
  Flags: 12,
  Checked: 13,
  Pressed: 14,
  Level: 15,
  PositionInSet: 16,
  SetSize: 17,
  ValueNow: 18,
  ValueMin: 19,
  ValueMax: 20,
  Current: 21,
  Orientation: 22,
  HasPopup: 23,
  Actions: 24,
  Controls: 25,
  DescribedBy: 26,
  Details: 27,
  ErrorMessage: 28,
  ActiveDescendant: 29,
  Children: 30,
} as const;
export type SemanticsKind = (typeof SemanticsKind)[keyof typeof SemanticsKind];
