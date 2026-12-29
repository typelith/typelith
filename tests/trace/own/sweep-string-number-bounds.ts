// boundary argument sweep: string and number methods × boundary arguments
const B: number[] = [0, 1, 2, 3, 4, 5, -1, -2, -5, -6, 0.5, 1.9, -0.5, NaN, Infinity, -Infinity, 4294967295, 4294967296, 2147483647, 2147483648, -2147483648, -2147483649, 1e21];
function show(label: string, f: () => string): void {
  let r: string;
  try { r = f(); } catch (e) { r = "!" + (e instanceof Error ? e.name : "throw"); }
  console.log(label + " " + r);
}
const S: string = "héllo";
const N1: number = 1234.5678;
const N2: number = 1e21;
const N3: number = 0.000001234;
const N0: number = 0;
const N4: number = 255.5;
const N5: number = -7;
const P = "a\u{1F600}b";
for (const x of B) {
  show("charAt " + x, (): string => JSON.stringify(S.charAt(x)) + String(S.charCodeAt(x)) + "|" + String(P.codePointAt(x)) + "|" + String(S.at(x)) + "|" + String(S[x]));
  show("slice1 " + x, (): string => S.slice(x) + "|" + S.substring(x));
  show("search " + x, (): string => String(S.indexOf("l", x)) + String(S.lastIndexOf("l", x)) + String(S.includes("l", x)) + String(S.startsWith("l", x)) + String(S.endsWith("l", x)));
  show("split " + x, (): string => S.split("", x).join("/") + "|" + "a,b,c".split(",", x).join("/"));
  show("fromCharCode " + x, (): string => String(String.fromCharCode(x).charCodeAt(0)) + ":" + String(String.fromCharCode(x).length));
  show("fromCodePoint " + x, (): string => String(String.fromCodePoint(x).length));
  if (x < 1000) {
    show("repeat " + x, (): string => "ab".repeat(x));
    show("pad " + x, (): string => S.padStart(x, "xy") + "|" + S.padEnd(x, "xy") + "|" + S.padStart(x, "") + "|" + S.padEnd(x));
  } else {
    show("repeat0 " + x, (): string => String("".repeat(x).length));
    show("repeatBig " + x, (): string => String("ab".repeat(x).length > 0));
  }
  show("toString " + x, (): string => N4.toString(x) + "|" + N5.toString(x));
  show("toFixed " + x, (): string => N1.toFixed(x) + "|" + N2.toFixed(x) + "|" + N3.toFixed(x));
  show("toPrecision " + x, (): string => N1.toPrecision(x) + "|" + N3.toPrecision(x));
  show("toExponential " + x, (): string => N1.toExponential(x) + "|" + N0.toExponential(x));
  show("parseInt " + x, (): string => String(parseInt("zz", x)) + "|" + String(parseInt("101", x)));
  show("normalize/locale " + x, (): string => String(Math.round(x)) + String(Math.trunc(x)) + String(x | 0) + String(x >>> 0) + String(x << 1) + String(Math.clz32(x)) + String(Math.imul(x, 3)));
  for (const y of B) {
    show("slice " + x + " " + y, (): string => S.slice(x, y) + "|" + S.substring(x, y) + "|" + P.slice(x, y).length);
    show("ends " + x + " " + y, (): string => String(S.endsWith("llo", y)) + String(S.startsWith("llo", x)) + String(x % y) + "|" + String(x ** y === y ** x));
  }
}
show("replaceAll", (): string => "aaa".replaceAll("", "-") + "|" + "".replaceAll("", "-") + "|" + "abc".replace("", "-"));
show("split empty", (): string => "".split("").length + "|" + "".split(",").length + "|" + "abc".split("abc").length);
