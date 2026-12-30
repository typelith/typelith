import { View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, traceNodeCalls, styleField, setDarkMode, isDarkMode, nodeX, nodeY, parentOf } from "@lapisui/core/native-test";
const variant = signal("primary");
let card = 0;
let title = 0;
let muted = 0;
let btn = 0;
let side = 0;
function App() {
    return (<View ref={(n) => (card = nativeNode(n))} class="flex flex-col gap-2 p-18 rounded-card bg-background border border-border">
      <Text ref={(n) => (title = nativeNode(n))} class="text-md text-foreground">Title</Text>
      <Text ref={(n) => (muted = nativeNode(n))} class="text-sm text-muted-foreground dark:text-brand-50">muted</Text>
      <Button ref={(n) => (btn = nativeNode(n))} class={["rounded px-2 hover:bg-brand-500", variant.value === "primary" ? "bg-primary" : "bg-accent/50"]}>go</Button>
      <View ref={(n) => (side = nativeNode(n))} class="w-8 md:w-sidebar bg-brand"/>
    </View>);
}
function hex(n: number): string {
    return "#" + (n + 4294967296).toString(16).slice(1);
}
function show(what: string): void {
    console.log(what + " dark=" + isDarkMode());
    console.log("  card pad " + styleField(card, 11) + " radius " + styleField(card, 24) + " bg " + hex(styleField(card, 20)) + " border " + hex(styleField(card, 22)));
    console.log("  title size " + styleField(title, 27) + "/" + styleField(title, 28) + " color " + hex(styleField(title, 21)));
    console.log("  muted color " + hex(styleField(muted, 21)));
    console.log("  btn radius " + styleField(btn, 24) + " bg " + hex(styleField(btn, 20)));
    console.log("  side w " + styleField(side, 6) + " bg " + hex(styleField(side, 20)));
}
function at(n: number): [
    number,
    number
] {
    let x = 0;
    let y = 0;
    for (let m = n; m !== 0; m = parentOf(m)) {
        x += nodeX(m);
        y += nodeY(m);
    }
    return [x + 2, y + 2];
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 500, height: 400, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
app.frame();
sum();
show("light");
setDarkMode(true);
app.frame();
sum();
show("dark");
const [bx, by] = at(btn);
app.move(bx, by);
app.frame();
sum();
show("dark, pointer over the button");
(variant.value = "accent");
app.frame();
sum();
show("dark, accent");
app.move(400, 390);
setDarkMode(false);
app.setViewport(640, 400);
app.frame();
sum();
show("light, 640 wide");
app.stop();
