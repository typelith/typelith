import { View, Text, Theme } from "@lapisui/core";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, traceNodeCalls, styleField, isDarkMode } from "@lapisui/core/native-test";
// The theme is not reactive. Theme.colorScheme is a plain read; Theme.setColorScheme switches the host's light / dark (dark: and semantic colors are chosen by Rust from the flag,
// both style sets are computed at compile time) and refresh() rebuilds from the root, which updates the text reading Theme.colorScheme.
let renders = 0;
let card = 0;
let label = 0;
function App() {
    renders++;
    return (<View ref={(n) => (card = nativeNode(n))} class="flex flex-col p-2 bg-background">
      <Text ref={(n) => (label = nativeNode(n))} class="text-sm text-foreground dark:text-brand-50">{"scheme " + Theme.colorScheme + " render " + renders}</Text>
    </View>);
}
function hex(n: number): string {
    return "#" + (n + 4294967296).toString(16).slice(1);
}
function show(what: string): void {
    console.log(what + ": setting " + Theme.colorSchemeSetting + " dark=" + isDarkMode() + " renders " + renders);
    console.log("  card bg " + hex(styleField(card, 20)) + " label color " + hex(styleField(label, 21)));
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 240, height: 80 });
app.traceTransactions(true);
app.frame();
show("start");
Theme.setColorScheme("dark");
show("after setColorScheme(dark), before the microtask");
await Promise.resolve();
app.frame();
show("dark");
Theme.setColorScheme("dark");
await Promise.resolve();
show("dark again (no-op)");
Theme.setColorScheme("system");
await Promise.resolve();
app.frame();
show("system");
app.stop();
console.log("end");
