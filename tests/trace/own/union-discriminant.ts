// Discriminated unions of object types with a `kind` field.
type Shape =
  | { kind: "circle"; r: number }
  | { kind: "rect"; w: number; h: number }
  | { kind: "tri"; a: number; b: number; c: number };
function area(s: Shape): number {
  switch (s.kind) {
    case "circle":
      return Math.PI * s.r * s.r;
    case "rect":
      return s.w * s.h;
    case "tri": {
      const p = (s.a + s.b + s.c) / 2;
      return Math.sqrt(p * (p - s.a) * (p - s.b) * (p - s.c));
    }
  }
}
function name(s: Shape): string {
  if (s.kind === "circle") return `circle r=${s.r}`;
  else if (s.kind === "rect") return `rect ${s.w}x${s.h}`;
  return `tri ${s.a},${s.b},${s.c}`;
}
const shapes: Shape[] = [
  { kind: "circle", r: 1 },
  { kind: "rect", w: 2, h: 5 },
  { kind: "tri", a: 3, b: 4, c: 5 },
];
for (const s of shapes) console.log(name(s), area(s).toFixed(4));
type Result = { ok: true; value: number } | { ok: false; error: string };
function div(a: number, b: number): Result {
  return b === 0 ? { ok: false, error: "division by zero" } : { ok: true, value: a / b };
}
for (const r of [div(1, 4), div(1, 0)]) {
  if (r.ok) console.log("value", r.value);
  else console.log("error", r.error);
}
