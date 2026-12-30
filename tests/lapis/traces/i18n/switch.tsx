import { View, Text } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls } from "@lapisui/core/native-test";
import { t, msg, plural, select, selectOrdinal, num } from "@typelith/i18n/macro";
import { i18n, translate } from "@typelith/i18n/lapis";
// The language is not reactive. t`…` is compiled per language into functions and the call site keeps only a dense id; after i18n.setLocale installs the catalog, refresh() rebuilds from the root,
// and the rebuild updates the text read. At module top level use msg (deferred translation) and translate at render. Number formats and plural categories go through ICU4X natively,
// and every language (including the percent, thousands separator and fraction plural category of ru) must match Node byte for byte.
const TITLE = msg`Inbox`;
const GREETING = msg({ message: "Welcome back, {name}!" });
let renders = 0;
function Inbox(props: { name: string; unread: number; role: string; place: number }) {
    renders++;
    return (<View class="flex flex-col gap-1">
      <Text>{translate(TITLE) + " (" + i18n.locale + ")"}</Text>
      <Text>{t`Hello ${props.name}`}</Text>
      <Text>{t`You have ${plural(props.unread, { 0: "no messages", one: "# message", other: "# messages" })}`}</Text>
      <Text>{select(props.role, { admin: "Administrator", other: "Member" })}</Text>
      <Text>{t`You finished ${selectOrdinal(props.place, { one: "#st", two: "#nd", few: "#rd", other: "#th" })}`}</Text>
      <Text>{t`Progress: ${num(0.25, "percent")}`}</Text>
      <Text>{translate(GREETING, { name: props.name })}</Text>
    </View>);
}
function show(what: string): void {
    console.log(what + ": locale " + i18n.locale + ", renders " + renders);
    for (const n of [0, 1, 2, 5, 21, 22, 111, 1001, 12345, 1.5]) console.log("  " + n + " -> " + count(n));
}
function count(n: number): string {
    return t`${plural(n, { one: "# file", other: "# files" })}`;
}
traceNodeCalls(true);
const app = renderNativeTest(() => <Inbox name="Ann" unread={3} role="admin" place={2}/>, { width: 320, height: 200 });
app.frame();
show("start");
console.log("locales " + i18n.locales.join(",") + " source " + i18n.sourceLocale);
console.log("negotiate zh-CN -> " + i18n.negotiate(["zh-CN", "en"]) + ", ru-RU -> " + i18n.negotiate(["ru-RU"]) + ", fr -> " + i18n.negotiate(["fr"]));
await i18n.setLocale("zh-Hans");
app.frame();
show("zh-Hans");
await i18n.setLocale("zh-Hans");
show("zh-Hans again (no-op)");
await i18n.setLocale("ru");
app.frame();
show("ru");
try {
    await i18n.setLocale("fr");
} catch (e) {
    console.log("setLocale(fr): " + (e instanceof RangeError ? "RangeError" : "other"));
}
app.stop();
console.log("end");
