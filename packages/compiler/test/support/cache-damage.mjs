/** What a power loss may leave of a tier0 entry that was renamed before its bytes reached the disk: name → damaged bytes. */
export const DAMAGE = {
  "cut short": raw => raw.slice(0, raw.length >> 1),
  "cut in the header": raw => raw.slice(0, 14),
  "0 bytes long": () => new Uint8Array(0),
  "all zeros": raw => new Uint8Array(raw.length),
  "zeros in the middle": raw => {
    const out = raw.slice(), from = 20 + ((raw.length - 20) >> 2), to = Math.max(from + 1, raw.length - ((raw.length - 20) >> 2));
    if (out.subarray(from, to).every(b => b === 0)) out[from] = 1; // zeros already: another byte is the damage
    else out.fill(0, from, to);
    return out;
  },
  "zeros at the end": raw => {
    const out = raw.slice(), from = raw.length - Math.max(1, (raw.length - 20) >> 2);
    if (out.subarray(from).every(b => b === 0)) out[from] = 1;
    else out.fill(0, from);
    return out;
  },
  "of the right length with other content": raw => raw.map((b, i) => i < 20 ? b : b ^ 0x5a),
  "of the right length with one bit changed": raw => { const out = raw.slice(); out[raw.length - 1] ^= 1; return out; },
};
