// Bucketing of corpus-run failures: programs with one cause fall under one key, with names, type numbers and positions erased.

/** Frontend diagnostics: code + construct (shared with check-corpus). */
export function diagBucket(d) {
  let msg = String(d.message ?? "");
  const m = /^(.*?) is not supported by lithEmitTir yet/.exec(msg);
  if (m) msg = m[1];
  msg = msg
    .replace(/"[^"]*"/g, '"…"')
    .replace(/'[^']*'/g, "'…'")
    .replace(/`[^`]*`/g, (s) => (s.length <= 24 ? s : "`…`"))
    .replace(/\bt\d+\b/g, "tN")
    .replace(/#\d+/g, "#N")
    .replace(/\b\d+\b/g, "N")
    .replace(/type .* \[([^\]]*)\] is outside the supported type model.*/, "type outside the supported type model: $1")
    .replace(/object type .* is not supported.*/, "object type (non-anonymous, non-class)")
    .slice(0, 160);
  return `${d.code} ${msg}`;
}

/** Backend ICE / LLVM / link: removes module keys and positions, DefKeys and numbers, keeping the construct name. */
export function backendBucket(detail) {
  return String(detail)
    .replace(/^ICE \[[^\]]*\]:\s*/, "")
    .replace(/\(([^()]*[#:/][^()]*)\)/g, "(…)")
    .replace(/(?:\/[\w.@+-]+)+\/?/g, "<path>")
    .replace(/\b[tvb]\d+\b/g, (s) => `${s[0]}N`)
    .replace(/@lith_[\w.$]+/g, "@lith_…")
    .replace(/\bmod_[0-9a-f]+\b/g, "mod_…")
    .replace(/0x[0-9a-f]+/gi, "0x…")
    .replace(/\b\d+\b/g, (n, at, all) => (/(?:unary|binary) op [^:]*$/.test(all.slice(0, at)) ? n : "N"))
    .slice(0, 160);
}

export function bucketOf(r) {
  switch (r.category) {
    case "fe-reject": return r.diags?.length ? diagBucket(r.diags[0]) : "(no diagnostics)";
    case "ice":
    case "llvm":
    case "link":
    case "fe-crash":
    case "tool-error":
    case "cache-mismatch":
      return backendBucket(r.detail ?? "");
    case "wrong-exit": return r.run?.uncaught ? `exit ${r.run.code}: ${backendBucket(r.run.uncaught)}` : `exit ${r.run?.code}`;
    case "crash": return `signal ${r.run?.signal}`;
    case "wrong-output": {
      const m = /expected (\d+) bytes, got (\d+)/.exec(r.detail ?? "");
      if (m && m[2] === "0") return "no stdout";
      if (m && /differs at byte (\d+)/.exec(r.detail)?.[1] === m[2]) return "stdout is a truncated prefix";
      return "stdout differs";
    }
    case "not-run": return r.detail;
    default: return "";
  }
}
