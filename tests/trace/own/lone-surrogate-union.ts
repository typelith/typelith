// Lone surrogates are distinct string literal types. A string table keyed by lossy UTF-8
// decoding reads "\ud800" and "\ud801" (WTF-8 ED A0 80 / ED A0 81) both as U+FFFD U+FFFD U+FFFD, so the union
// below would lose a member.
type K = "\ud800" | "\ud801" | "�";

const table: Record<K, number> = { "\ud800": 1, "\ud801": 2, "�": 3 };

function pick(k: K): number {
  return table[k];
}

function name(k: K): string {
  switch (k) {
    case "\ud800":
      return "d800";
    case "\ud801":
      return "d801";
    case "�":
      return "fffd";
  }
}

function hex(k: K): string {
  return k.charCodeAt(0).toString(16);
}

const keys: K[] = ["\ud801", "�", "\ud800"];
console.log(keys.map(pick).join(","));
console.log(keys.map(name).join(","));
console.log(keys.map(hex).join(","));
const seen = new Map<K, number>();
for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + pick(k));
console.log(seen.size, seen.get("\ud800"), seen.get("\ud801"), seen.get("�"));
console.log(Object.keys(table).map((k) => k.charCodeAt(0).toString(16)).join(","));
