// Experimental lapis/text-input API. EditSessionClient handles transport; the mirror only dispatches DOM events and reconciles controlled values.
export { charset, mask, letterCase, maxLength, singleLine, encodeFilters, decodeFilters } from './filters.js';
export type { InputFilter } from './filters.js';
/** One operation (flat form of the Rust Op): replaces [start, end) with text in the text before applying. */
export interface EditOp {
  readonly rev: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly origin: number;
  readonly inputType: string;
  /** COMP_* bits */
  readonly comp: number;
  readonly anchor: number;
  readonly focus: number;
  /** -1: no composition */
  readonly markedStart: number;
  readonly markedEnd: number;
}

export interface EditAck { readonly baseRev: number; readonly status: number; readonly rev: number }

/** Delta batch, T0 to T1. */
export interface EditBatch {
  readonly sid: number;
  readonly fromRev: number;
  readonly toRev: number;
  readonly anchor: number;
  readonly focus: number;
  readonly markedStart: number;
  readonly markedEnd: number;
  readonly ops: readonly EditOp[];
  readonly acks: readonly EditAck[];
}

/** Event dispatched by the mirror (the host wraps it into a DOM event object). */
export interface EditEvent {
  readonly type: 'beforeinput' | 'input' | 'compositionstart' | 'compositionupdate' | 'compositionend' | 'selectionchange';
  readonly data: string | null;
  readonly inputType: string;
  readonly isComposing: boolean;
  /** getTargetRanges() of beforeinput: [start, end) in the text before the operation */
  readonly start: number;
  readonly end: number;
}

/** T1 to T0 messages (EditSessionClient writes them into the UiCommit). */
export interface SessionTransport {
  rewrite(sid: number, baseRev: number, start: number, end: number, text: string, force: boolean): void;
  setSelection(sid: number, baseRev: number, anchor: number, focus: number, origin: number): void;
  ack(sid: number, rev: number): void;
}

export const COMP_START = 1;
export const COMP_UPDATE = 2;
export const COMP_END = 4;
/** Origin numbers (as Origin::ALL in crates/lapis-edit/src/op.rs). */
export const ORIGIN_IME = 0;
export const ORIGIN_KEY = 1;
export const ORIGIN_PROGRAM = 7;
/** Rewrite result (as RewriteStatus::code). */
export const REWRITE_APPLIED = 0;
export const REWRITE_PENDING = 1;
export const REWRITE_DROPPED = 2;

/** InputType number to DOM name (as InputType::ALL in op.rs). */
export const INPUT_TYPES: readonly string[] = [
  '', 'insertText', 'insertReplacementText', 'insertLineBreak', 'insertCompositionText', 'insertFromPaste', 'insertFromDrop', 'insertFromYank',
  'insertTranspose', 'deleteContentBackward', 'deleteContentForward', 'deleteWordBackward', 'deleteWordForward', 'deleteSoftLineBackward',
  'deleteSoftLineForward', 'deleteHardLineBackward', 'deleteHardLineForward', 'deleteByCut', 'deleteByDrag', 'historyUndo', 'historyRedo',
];

export class TextInputMirror {
  text: string;
  anchor: number;
  focus: number;
  markedStart: number;
  markedEnd: number;
  rev: number;
  /** baseRev of the rewrite in flight (-1: none) */
  inflight = -1;
  /** value requested by the program (setRangeText or a program write to an uncontrolled field); when null, reconcile with the controlled value */
  requested: string | null = null;
  constructor(readonly sid: number, text: string, anchor: number, focus: number, markedStart: number, markedEnd: number, rev: number, readonly transport: SessionTransport) {
    this.text = text; this.anchor = anchor; this.focus = focus; this.markedStart = markedStart; this.markedEnd = markedEnd; this.rev = rev;
  }
  get selectionStart(): number { return Math.min(this.anchor, this.focus); }
  get selectionEnd(): number { return Math.max(this.anchor, this.focus); }
  get selectionDirection(): 'forward' | 'backward' | 'none' { return this.anchor < this.focus ? 'forward' : this.anchor > this.focus ? 'backward' : 'none'; }
  get composing(): boolean { return this.markedStart >= 0; }

  /**
   * Receives one batch: updates the mirror operation by operation and dispatches events (beforeinput sees the value before, input the value after). Program origin (echo of its own rewrite) dispatches no
   * beforeinput / input. fromRev differing from mirror.rev means a lost batch: returns false and the host resynchronizes fully (should not happen; a bug).
   */
  applyBatch(b: EditBatch, dispatch: (e: EditEvent) => void): boolean {
    if (b.sid !== this.sid) return true;
    if (b.fromRev !== this.rev) return false;
    const beforeAnchor = this.anchor, beforeFocus = this.focus;
    for (const op of b.ops) {
      const markedText = this.markedStart >= 0 ? this.text.substring(this.markedStart, this.markedEnd) : '';
      if ((op.comp & COMP_START) !== 0) dispatch({ type: 'compositionstart', data: '', inputType: '', isComposing: true, start: op.start, end: op.end });
      const changes = op.start !== op.end || op.text.length > 0;
      const composition = op.inputType === 'insertCompositionText';
      const deleting = op.inputType.startsWith('delete');
      const data = deleting ? null : op.text;
      const loud = changes && op.origin !== ORIGIN_PROGRAM;
      if (loud) dispatch({ type: 'beforeinput', data, inputType: op.inputType, isComposing: composition, start: op.start, end: op.end });
      if (changes) this.text = this.text.substring(0, op.start) + op.text + this.text.substring(op.end);
      this.anchor = op.anchor; this.focus = op.focus; this.markedStart = op.markedStart; this.markedEnd = op.markedEnd; this.rev = op.rev;
      if (loud) {
        if (composition) dispatch({ type: 'compositionupdate', data: op.text, inputType: '', isComposing: true, start: op.start, end: op.start + op.text.length });
        dispatch({ type: 'input', data, inputType: op.inputType, isComposing: composition, start: op.start, end: op.start + op.text.length });
      }
      if ((op.comp & COMP_END) !== 0) dispatch({ type: 'compositionend', data: changes ? op.text : markedText, inputType: '', isComposing: false, start: op.start, end: op.start + op.text.length });
    }
    this.rev = b.toRev; this.anchor = b.anchor; this.focus = b.focus; this.markedStart = b.markedStart; this.markedEnd = b.markedEnd;
    for (const a of b.acks) if (a.baseRev === this.inflight && a.status !== REWRITE_PENDING) this.inflight = -1;
    if (this.anchor !== beforeAnchor || this.focus !== beforeFocus) dispatch({ type: 'selectionchange', data: null, inputType: '', isComposing: false, start: this.selectionStart, end: this.selectionEnd });
    return true;
  }

  /** Acknowledges up to the current rev (lets T0 truncate its log when there is no rewrite). */
  ack(): void { this.transport.ack(this.sid, this.rev); }

  /** Controlled value reconciliation: when desired differs from the mirror and no rewrite is in flight, send the minimal rewrite (between common prefix and suffix). Returns whether it sent one. */
  reconcile(desired: string, force = false): boolean {
    if (this.inflight >= 0 || desired === this.text) return false;
    const old = this.text;
    let p = 0;
    while (p < old.length && p < desired.length && old.charCodeAt(p) === desired.charCodeAt(p)) p++;
    if (p > 0 && p < old.length && isLow(old.charCodeAt(p))) p--;
    let s = 0;
    while (s < old.length - p && s < desired.length - p && old.charCodeAt(old.length - 1 - s) === desired.charCodeAt(desired.length - 1 - s)) s++;
    if (s > 0 && old.length - s > p && isLow(old.charCodeAt(old.length - s))) s--;
    this.inflight = this.rev;
    this.transport.rewrite(this.sid, this.rev, p, old.length - s, desired.substring(p, desired.length - s), force);
    return true;
  }

  /** setRangeText: a program changes a range (sends a rewrite; the mirror updates when the echo arrives). */
  replace(start: number, end: number, text: string): void {
    const s = Math.max(0, Math.min(this.text.length, start)), e = Math.max(s, Math.min(this.text.length, end));
    this.requested = this.text.substring(0, s) + text + this.text.substring(e);
    this.reconcile(this.requested);
  }

  /** setSelectionRange (program) or a pointer default action: sends SetSel; a program selection is dropped if the user changed the selection after baseRev. */
  setSelection(anchor: number, focus: number, origin = ORIGIN_PROGRAM): void {
    this.transport.setSelection(this.sid, this.rev, anchor, focus, origin);
  }
}

function isLow(c: number): boolean { return c >= 0xdc00 && c <= 0xdfff; }
