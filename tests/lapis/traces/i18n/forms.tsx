import { t, msg, plural, select, num, date } from "@typelith/i18n/macro";
import { i18n, translate } from "@typelith/i18n";
// The ways of writing the macros (no UI: call t in a function; after switching language a call gives the text of the new language).
//   t({ message, context, comment }): one source sentence with different meanings (msgctxt of .po); when message is an ICU string the values come from values.
//   a value taken with msg at module top level is kept with the descriptor and translate(d, values) may override by name; t(descriptor) translates at run time.
//   branches of plural may nest select and ${…}; # is the number formatted in the current language; the value of date is a Date or milliseconds.
const SAVED = msg`Saved ${3} items`;
const OPEN_MENU = msg({ message: "Open", context: "menu" });
const day = new Date(Date.UTC(2026, 11, 3, 12, 0, 0));
function lines(user: { name: string; gender: string }, guests: number): string[] {
    return [
        t({ message: "Open", context: "verb", comment: "Button that opens a file" }) + " / " + t(OPEN_MENU),
        t({ message: "{host} invites {guests, plural, offset:1 =0 {nobody} =1 {{guest}} one {{guest} and # other} other {{guest} and # others}}", values: { host: user.name, guests, guest: "Bob" } }),
        t`${plural(guests, { one: `${select(user.gender, { female: "her", male: "his", other: "their" })} # guest`, other: `${select(user.gender, { female: "her", male: "his", other: "their" })} # guests` })}`,
        t`Total: ${num(234.5, "integer")} on ${date(day, "medium")}`,
        t`Outer ${t`inner`} done`,
        translate(SAVED) + " / " + translate(SAVED, { 0: 7 }),
    ];
}
function show(): void {
    console.log("[" + i18n.locale + "]");
    for (const g of [0, 1, 2, 3]) for (const line of lines({ name: "Ann", gender: g % 2 === 0 ? "female" : "male" }, g)) console.log("  " + line);
}
show();
await i18n.setLocale("zh-Hans");
show();
await i18n.setLocale("ru");
show();
