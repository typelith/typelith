export class Utf8Sequence {
  code = 0;
  needed = 0;
  seen = 0;
  lower = 128;
  upper = 191;
}

export function resetSequence(state: Utf8Sequence): void {
  state.code = 0; state.needed = 0; state.seen = 0;
  state.lower = 128; state.upper = 191;
}

// WHATWG UTF-8 decoder. Nonnegative results are Unicode scalars. An invalid
// continuation terminates the old sequence and starts another on the same byte.
export const PENDING = -1;
export const INVALID = -2;
export const RECONSUME = -3;

export function utf8Step(state: Utf8Sequence, byte: number): number {
  if (state.needed === 0) {
    if (byte <= 127) return byte;
    if (byte >= 194 && byte <= 223) {
      state.needed = 1; state.code = byte & 31;
    } else if (byte >= 224 && byte <= 239) {
      state.needed = 2; state.code = byte & 15;
      if (byte === 224) state.lower = 160;
      if (byte === 237) state.upper = 159;
    } else if (byte >= 240 && byte <= 244) {
      state.needed = 3; state.code = byte & 7;
      if (byte === 240) state.lower = 144;
      if (byte === 244) state.upper = 143;
    } else return INVALID;
    return PENDING;
  }
  if (byte < state.lower || byte > state.upper) {
    resetSequence(state);
    return RECONSUME;
  }
  state.lower = 128; state.upper = 191;
  state.code = state.code * 64 + (byte & 63);
  state.seen++;
  if (state.seen < state.needed) return PENDING;
  const cp = state.code;
  resetSequence(state);
  return cp;
}
