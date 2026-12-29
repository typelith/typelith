// Shared pure color parsing for native styles and frame-driven motion.
function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

/** End of the number (optional sign and decimals) that starts at s[i]; returns i when there is no number. */
export function numEnd(s: string, i: number): number {
  let j = i;
  const n = s.length;
  if (j < n && (s.charCodeAt(j) === 45 || s.charCodeAt(j) === 43)) j++;
  const d0 = j;
  while (j < n && isDigit(s.charCodeAt(j))) j++;
  let digits = j - d0;
  if (j < n && s.charCodeAt(j) === 46) {
    j++;
    const f0 = j;
    while (j < n && isDigit(s.charCodeAt(j))) j++;
    digits += j - f0;
  }
  return digits === 0 ? i : j;
}

function hexDigit(c: number): number {
  if (c >= 48 && c <= 57) return c - 48;
  if (c >= 97 && c <= 102) return c - 87;
  if (c >= 65 && c <= 70) return c - 55;
  return -1;
}

/** Color string to 0xRRGGBBAA; -1 when not recognized. */
export function parseColor(src: string): number {
  const s = src.trim().toLowerCase();
  if (s === "transparent") return 0;
  if (s === "black") return 0x000000ff;
  if (s === "white") return 0xffffffff;
  if (s.startsWith("#")) {
    const n = s.length - 1;
    if (n !== 3 && n !== 4 && n !== 6 && n !== 8) return -1;
    let v = 0;
    const short = n <= 4;
    for (let i = 1; i <= n; i++) {
      const d = hexDigit(s.charCodeAt(i));
      if (d < 0) return -1;
      v = short ? v * 256 + d * 17 : v * 16 + d;
    }
    if (n === 3 || n === 6) v = v * 256 + 255;
    return v;
  }
  if (!(s.startsWith("rgb(") || s.startsWith("rgba(")) || !s.endsWith(")")) return -1;
  const inner = s.substring(s.indexOf("(") + 1, s.length - 1);
  const parts: string[] = [];
  if (inner.indexOf(",") >= 0) {
    for (const p of inner.split(",")) parts.push(p.trim());
  } else {
    let cur = "";
    for (let i = 0; i <= inner.length; i++) {
      const c = i < inner.length ? inner.charCodeAt(i) : 32;
      if (c === 32 || c === 9 || c === 47) {
        if (cur !== "") parts.push(cur);
        cur = "";
      } else cur += inner.substring(i, i + 1);
    }
  }
  if (parts.length !== 3 && parts.length !== 4) return -1;
  let v = 0;
  for (let k = 0; k < 4; k++) {
    let x = 255;
    if (k < parts.length) {
      const p = parts[k]!;
      const e = numEnd(p, 0);
      if (e === 0 || p.charCodeAt(0) === 45) return -1;
      const num = parseFloat(p.substring(0, e));
      const pct = e < p.length && p.substring(e) === "%";
      if (e < p.length && !pct) return -1;
      if (k < 3) x = pct ? (num * 255) / 100 : num;
      else x = (pct ? num / 100 : num) * 255;
      if (x > 255) return -1;
      x = Math.round(x);
    }
    v = v * 256 + x;
  }
  return v;
}

