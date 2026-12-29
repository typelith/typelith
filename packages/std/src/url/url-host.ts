import { Encoding } from "lith:internal:system";
import { __StrBuf } from "../values/util.js";
import { EOF } from "./url-parser.js";
import { isAsciiDigit, isAsciiHex, hexVal, SET_C0, putEncoded, percentDecodeBytes, utf8Decode } from "./url-search-params.js";

// ---- Host -------------------------------------------------------------------------------------------------------------

function forbiddenHost(c: number): boolean {
  return c === 0 || c === 9 || c === 0xa || c === 0xd || c === 0x20 || c === 0x23 || c === 0x2f || c === 0x3a || c === 0x3c ||
    c === 0x3e || c === 0x3f || c === 0x40 || c === 0x5b || c === 0x5c || c === 0x5d || c === 0x5e || c === 0x7c;
}

/** One IPv4 part (§3.5 IPv4 number parser); -1 on failure. */
function ipv4Number(s: string): number {
  if (s.length === 0) return -1;
  let r = 10;
  let i = 0;
  if (s.length >= 2 && s.charCodeAt(0) === 0x30 && (s.charCodeAt(1) | 0x20) === 0x78) { r = 16; i = 2; }
  else if (s.length >= 2 && s.charCodeAt(0) === 0x30) { r = 8; i = 1; }
  if (i === s.length) return 0;
  let v = 0;
  for (; i < s.length; i++) {
    const c = s.charCodeAt(i);
    let d = -1;
    if (r === 16) { if (isAsciiHex(c)) d = hexVal(c); }
    else if (isAsciiDigit(c)) d = c - 0x30;
    if (d < 0 || d >= r) return -1;
    v = v * r + d;
  }
  return v;
}

function endsInNumber(s: string): boolean {
  const parts = s.split(".");
  if (parts[parts.length - 1] === "") {
    if (parts.length === 1) return false;
    parts.pop();
  }
  const last = parts[parts.length - 1]!;
  if (last !== "") {
    let digits = true;
    for (let i = 0; i < last.length; i++) if (!isAsciiDigit(last.charCodeAt(i))) digits = false;
    if (digits) return true;
  }
  return ipv4Number(last) >= 0;
}

/** IPv4 → 32-bit number; -1 on failure. */
function parseIpv4(s: string): number {
  const parts = s.split(".");
  if (parts[parts.length - 1] === "" && parts.length > 1) parts.pop();
  if (parts.length > 4) return -1;
  const nums: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const v = ipv4Number(parts[i]!);
    if (v < 0) return -1;
    nums.push(v);
  }
  for (let i = 0; i < nums.length - 1; i++) if (nums[i]! > 255) return -1;
  const last = nums[nums.length - 1]!;
  if (last >= Math.pow(256, 5 - nums.length)) return -1;
  let ip = last;
  for (let i = 0; i < nums.length - 1; i++) ip += nums[i]! * Math.pow(256, 3 - i);
  return ip;
}

function serializeIpv4(ip: number): string {
  let out = "";
  let n = ip;
  for (let i = 0; i < 4; i++) {
    const d = n % 256;
    out = (i === 0 ? "" + d : d + "." ) + out;
    n = Math.floor(n / 256);
  }
  return out;
}

/** IPv6 (§3.5 IPv6 parser): 8 pieces; null on failure. */
function parseIpv6(input: string): number[] | null {
  const addr = [0, 0, 0, 0, 0, 0, 0, 0];
  let piece = 0;
  let compress = -1;
  let p = 0;
  const n = input.length - 2;
  const at = (k: number): number => (k < n ? input.charCodeAt(k + 1) : EOF);
  if (at(p) === 0x3a) {
    if (at(p + 1) !== 0x3a) return null;
    p += 2;
    piece++;
    compress = piece;
  }
  while (at(p) !== EOF) {
    if (piece === 8) return null;
    if (at(p) === 0x3a) {
      if (compress !== -1) return null;
      p++;
      piece++;
      compress = piece;
      continue;
    }
    let value = 0;
    let length = 0;
    while (length < 4 && isAsciiHex(at(p))) {
      value = value * 16 + hexVal(at(p));
      p++;
      length++;
    }
    if (at(p) === 0x2e) {
      if (length === 0) return null;
      p -= length;
      if (piece > 6) return null;
      let seen = 0;
      while (at(p) !== EOF) {
        let v4 = -1;
        if (seen > 0) {
          if (at(p) === 0x2e && seen < 4) p++;
          else return null;
        }
        if (!isAsciiDigit(at(p))) return null;
        while (isAsciiDigit(at(p))) {
          const d = at(p) - 0x30;
          if (v4 === -1) v4 = d;
          else if (v4 === 0) return null;
          else v4 = v4 * 10 + d;
          if (v4 > 255) return null;
          p++;
        }
        addr[piece] = addr[piece]! * 0x100 + v4;
        seen++;
        if (seen === 2 || seen === 4) piece++;
      }
      if (seen !== 4) return null;
      break;
    } else if (at(p) === 0x3a) {
      p++;
      if (at(p) === EOF) return null;
    } else if (at(p) !== EOF) return null;
    addr[piece] = value;
    piece++;
  }
  if (compress !== -1) {
    let swaps = piece - compress;
    piece = 7;
    while (piece !== 0 && swaps > 0) {
      const t = addr[compress + swaps - 1]!;
      addr[compress + swaps - 1] = addr[piece]!;
      addr[piece] = t;
      piece--;
      swaps--;
    }
  } else if (piece !== 8) return null;
  return addr;
}

function serializeIpv6(a: number[]): string {
  // Longest run of zeros (at least 2 pieces; the first among equal lengths)
  let best = -1;
  let bestLen = 1;
  for (let i = 0; i < 8; ) {
    if (a[i] === 0) {
      let j = i;
      while (j < 8 && a[j] === 0) j++;
      if (j - i > bestLen) { best = i; bestLen = j - i; }
      i = j;
    } else i++;
  }
  let out = "";
  let ignore0 = false;
  for (let i = 0; i < 8; i++) {
    if (ignore0 && a[i] === 0) continue;
    ignore0 = false;
    if (best === i) {
      out += i === 0 ? "::" : ":";
      ignore0 = true;
      continue;
    }
    out += a[i]!.toString(16);
    if (i !== 7) out += ":";
  }
  return out;
}

/** Host parsing (§3.5 host parser); null on failure. */
export function parseHost(input: string, notSpecial: boolean): string | null {
  if (input.length > 0 && input.charCodeAt(0) === 0x5b) {
    if (input.charCodeAt(input.length - 1) !== 0x5d) return null;
    const a = parseIpv6(input);
    return a === null ? null : "[" + serializeIpv6(a) + "]";
  }
  if (notSpecial) {
    // opaque host
    const out = new __StrBuf(input.length + 16);
    for (let i = 0; i < input.length; i++) {
      const c = input.codePointAt(i)!;
      if (c > 0xffff) i++;
      if (forbiddenHost(c)) return null;
      putEncoded(out, c, SET_C0, false);
    }
    return out.done();
  }
  const domain = utf8Decode(percentDecodeBytes(input, false));
  // Node preserves ASCII labels (including unassigned ACE labels) verbatim
  // apart from case folding. UTS #46 is needed only for Unicode input.
  let ascii = domain.toLowerCase();
  for (let i = 0; i < domain.length; i++) {
    const c = domain.charCodeAt(i);
    if (c >= 128) { ascii = Encoding.domainToAscii(domain); break; }
    if (forbiddenHost(c) || c <= 0x1f || c === 0x25 || c === 0x7f) return null;
  }
  if (ascii === "") return null;
  if (endsInNumber(ascii)) {
    const ip = parseIpv4(ascii);
    return ip < 0 ? null : serializeIpv4(ip);
  }
  return ascii;
}
