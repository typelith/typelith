import { t, plural, num } from "@typelith/i18n/macro";
import { i18n } from "@typelith/i18n";
// Placeholders are evaluated in the order of the source text: with text and number placeholders interleaved, side effects happen in the same order as in the same template literal without the macro;
// a variable written by another placeholder is also read in source order (k is read, then added to).
let log: string[] = [];
function s(x: string): string {
    log.push(x);
    return x;
}
function n(x: number): number {
    log.push("#" + x);
    return x;
}
let k = 1;
function show(): void {
    console.log("[" + i18n.locale + "]");
    log = [];
    const plain = `${s("a")} ${n(2)} ${s("c")} ${n(4)}`;
    console.log("  plain " + plain + " | " + log.join(","));
    log = [];
    const a = t`${s("a")} has ${plural(n(2), { one: "# item", other: "# items" })}, ${s("c")} costs ${num(n(4))}`;
    console.log("  " + a + " | " + log.join(","));
    log = [];
    const b = t({ message: "{b} and {c, plural, one {# cat} other {# cats}} and {a}", values: { b: s("B"), c: n(1), a: s("A") } });
    console.log("  " + b + " | " + log.join(","));
    k = 1;
    const c = t`${plural(k, { one: "# step", other: "# steps" })} then ${String(++k)}`;
    console.log("  " + c + " | k=" + k);
}
show();
await i18n.setLocale("zh-Hans");
show();
await i18n.setLocale("ru");
show();
