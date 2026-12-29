// LAPISFE-a: reading from arrays of enum values (const, numeric and string enums).
const enum Kind { View = 1, Text = 4, Icon = 5 }
enum K2 { A, B, C }
enum S { X = "x", Y = "y" }
function t(name: string, f: () => void) { try { f(); } catch (e) { console.log(name, "threw", (e as Error).message); } }
t("a1", () => { const kinds: Kind[] = [Kind.View, Kind.Text, Kind.Icon]; console.log(kinds.length, kinds[1]); let sum = 0; for (const k of kinds) sum += k; console.log(sum); });
t("a2", () => { const ks: K2[] = [K2.A, K2.C]; console.log(ks[1]); for (const k of ks) console.log(k); });
t("a3", () => { const ss: S[] = [S.X, S.Y]; console.log(ss[1]); for (const k of ss) console.log(k); });
function sumKinds(ks: Kind[]): number { let s = 0; for (let i = 0; i < ks.length; i++) s += ks[i]!; return s; }
t("a4", () => console.log(sumKinds([Kind.Icon, Kind.Text])));
t("a5", () => { const ks: Kind[] = []; ks.push(Kind.Text); ks.push(Kind.View); console.log(ks[0], ks.indexOf(Kind.View)); });
t("a6", () => { const m = new Map<Kind, string>(); m.set(Kind.Text, "t"); console.log(m.get(Kind.Text)); const ks = [...m.keys()]; console.log(ks[0]); });
t("a7", () => { const ks = [Kind.View, Kind.Text]; console.log(ks[1]); });
const kinds: Kind[] = [Kind.View, Kind.Text, Kind.Icon];
console.log(kinds.length, kinds[1]);
let sum = 0;
for (const k of kinds) sum += k;
console.log(sum);
