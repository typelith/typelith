import { iconOf } from "@lapisui/core/native-test";
import { Icon, View, Text } from "@lapisui/core";
import { Button } from "@lapisui/primitives/button";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// Icons: <icon name="…"> (literal, looked up in the Lucide table at compile time), icon={iconOf(…)} (passed through a property, the icon changes on reading a signal),
// 1em without a size, size-* sets the size, centering in padded and non-square boxes; color follows the text color (own, inherited, hover:, dark:). Node interface calls,
// per-frame transactions and framebuffer checksums match line by line on both sides, and the content of several transactions is asserted too.
import { For } from "@lapisui/core";
import { renderNativeTest, setDarkMode, traceNodeCalls, nodeW, nodeH, nodeX, nodeY, parentOf, type TxRecord } from "@lapisui/core/native-test";
const open = signal(false);
const big = signal(false);
let toggle = 0;
let chevron = 0;
let search = 0;
let plain = 0;
let wide = 0;
let tinted = 0;
function IconButton(props: {
    icon: "plus";
    label: string;
}) {
    return (<Button class="flex items-center gap-1 h-8 px-2 rounded border text-gray-700 hover:text-blue-600">
      <Icon name={props.icon} class="size-4"/>
      {props.label}
    </Button>);
}
const rows: readonly {
    icon: "inbox" | "lucide:trash-2";
    label: string;
}[] = [
    { icon: "inbox", label: "Inbox" },
    { icon: "lucide:trash-2", label: "Trash" },
    { icon: "inbox", label: "Again" },
];
function App() {
    return (<View class="flex flex-col gap-2 p-3 w-full h-full bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100">
      <View class="flex flex-row items-center gap-2">
        <IconButton icon={"plus"} label="New"/>
        <Button ref={(n) => (toggle = nativeNode(n))} onClick={() => (open.value = !open.value)} class="flex items-center justify-center size-8 rounded text-gray-500">
          <Icon ref={(n) => (chevron = nativeNode(n))} name={open.value ? "chevron-up" : "chevron-down"} class="size-5"/>
        </Button>
      </View>
      <View class="flex flex-row items-center gap-2 h-9 px-3 rounded-md border">
        <Icon ref={(n) => (search = nativeNode(n))} name="search" class="size-4 text-gray-500 dark:text-gray-300"/>
        <Text class="text-sm text-gray-400">Search</Text>
      </View>
      <View class="flex flex-col">
        <For each={rows}>
          {(r) => (<View class="flex flex-row items-center gap-2 h-8 px-2 text-sm">
              <Icon name={r.icon} class="size-4"/>
              {r.label}
            </View>)}
        </For>
      </View>
      <View class="flex flex-row items-end gap-3 text-green-600">
        <Icon ref={(n) => (plain = nativeNode(n))} name="circle-check"/>
        <Icon ref={(n) => (wide = nativeNode(n))} name="x" class={["w-12 h-6 p-1 bg-gray-100", big.value && "h-12"]}/>
        <Text class="text-2xl">
          <Icon ref={(n) => (tinted = nativeNode(n))} name="heart" class="text-red-500 hover:text-red-700"/>
        </Text>
      </View>
    </View>);
}
traceNodeCalls(true);
const app = renderNativeTest(App, { width: 300, height: 260, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
app.traceTransactions(true);
function check(name: string, ok: boolean): void {
    console.log((ok ? "ok " : "FAIL ") + name);
}
function icons(node: number): TxRecord[] {
    const g = app.groupOf(node);
    return app.lastTransaction().filter((r) => r.op === "glyphs" && r.id === g && r.v[2]! === 2);
}
function at(n: number): [
    number,
    number
] {
    let x = 0;
    let y = 0;
    for (let a = n; a !== 0; a = parentOf(a)) {
        x += nodeX(a);
        y += nodeY(a);
    }
    return [x, y];
}
console.log("-- mount");
app.frame();
sum();
const s0 = icons(search);
check("search: one icon record, 16 px at (0, 0)", s0.length === 1 && s0[0]!.v[1]! === 16 && s0[0]!.v[3]! === 1 && s0[0]!.v[5]! === 0 && s0[0]!.v[6]! === 0);
check("search: its own text colour", s0.length === 1 && s0[0]!.v[0]! === 0x6b7280ff);
check("unsized icon is 1em", nodeW(plain) === 16 && nodeH(plain) === 16 && icons(plain)[0]!.v[1]! === 16);
check("heart is 1em of text-2xl", nodeW(tinted) === 24 && icons(tinted)[0]!.v[1]! === 24);
const w0 = icons(wide);
check("non-square box: centred square inside the padding", w0.length === 1 && w0[0]!.v[1]! === 16 && w0[0]!.v[5]! === 16 && w0[0]!.v[6]! === 4);
const inbox: number = iconOf("inbox");
const plus: number = iconOf("plus");
check("a repeated name is one icon id", inbox === iconOf("inbox") && inbox !== plus);
console.log("-- toggle (icon={…} reads a signal)");
const [tx, ty] = at(toggle);
app.click(tx + 4, ty + 4);
app.frame();
sum();
const c1 = icons(chevron);
check("chevron switched: only its icon record", c1.length === 1 && c1[0]!.v[4]! === iconOf("chevron-up") - 1);
console.log("-- hover the heart (own hover: colour)");
const [hx, hy] = at(tinted);
app.move(hx + 4, hy + 4);
app.frame();
sum();
const h1 = icons(tinted);
check("heart re-tinted on hover", h1.length === 1 && h1[0]!.v[0]! === 0xb91c1cff);
console.log("-- grow the wide icon (size change)");
(big.value = true);
app.frame();
sum();
const w1 = icons(wide);
check("grown: 40 px square", w1.length === 1 && w1[0]!.v[1]! === 40 && w1[0]!.v[6]! === 4);
console.log("-- dark mode (inherited and variant colours)");
setDarkMode(true);
app.frame();
sum();
check("search: dark: colour", icons(search)[0]!.v[0]! === 0xd1d5dbff);
app.stop();
console.log("done");
