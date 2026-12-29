import { t, plural, select } from "@typelith/i18n/macro";
import { i18n } from "@typelith/i18n";
// Native finalize regression: a plural branch formatting `#` more than once (directly, with offset, across nested select / plural),
// plus canonical apostrophe/syntax-char escaping (`#{`, `#'{`) inside plural branches.
function lines(n: number, b: number, gender: string): string[] {
    return [
        t`${plural(n, { one: "# of # item", other: "# of # items" })}`,
        t({ message: "{n, plural, offset:1 =0 {none} one {# of # left} other {# of # left}}", values: { n } }),
        t`${plural(n, { one: `${select(gender, { female: "her # of #", other: "their # of #" })}`, other: `${select(gender, { female: "her # of #", other: "their # of #" })}` })}`,
        t`${plural(n, { one: `# vs ${plural(b, { one: "#/#", other: "#/#" })} (#)`, other: `# vs ${plural(b, { one: "#/#", other: "#/#" })} (#)` })}`,
        t({ message: "{n, plural, one {code '#{' and '#''{' = #} other {codes '#{' and '#''{' = #/#}}", values: { n } }),
    ];
}
function show(): void {
    console.log("[" + i18n.locale + "]");
    for (const n of [0, 1, 2]) {
        for (const line of lines(n, n + 1, n % 2 === 0 ? "female" : "male")) console.log("  " + line);
    }
}
show();
await i18n.setLocale("zh-Hans");
show();
await i18n.setLocale("ru");
show();
