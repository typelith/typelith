import { Image, View } from "@lapisui/core";
import { For } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, imageState, type Node } from "@lapisui/core/native-test";
// An element rebuilt around the same Blob shows the decoded image in its first frame. A Blob nobody shows is let go.
const encoded = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const blob = (): Blob => new Blob([Uint8Array.from(atob(encoded), c => c.charCodeAt(0))], { type: "image/png" });
const one = blob(), other = blob();
const shown = signal<{ id: number; data: Blob }[]>([{ id: 1, data: one }]);
let node!: Node;
const app = renderNativeTest(() => (
    <View class="flex flex-row w-full h-full">
      <For each={shown.value} by={x => x.id}>
        {x => <Image ref={el => (node = nativeNode(el))} src={x.value.data} class="size-10"/>}
      </For>
    </View>
), { width: 100, height: 50, checksum: true });
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await app.frameAsync(); };
app.frame();
console.log("first frame", imageState(node));
await settle();
const full = app.checksum();
console.log("decoded", imageState(node));
shown.value = [{ id: 2, data: one }];
app.frame();
console.log("rebuilt", imageState(node), app.checksum() === full);
shown.value = [{ id: 2, data: one }, { id: 3, data: one }];
app.frame();
console.log("second element", imageState(node));
shown.value = [{ id: 3, data: one }];
app.frame();
console.log("one left", imageState(node), app.checksum() === full);
shown.value = [];
app.frame();
app.frame();
shown.value = [{ id: 4, data: one }];
app.frame();
console.log("let go", imageState(node));
await settle();
console.log("decoded again", imageState(node), app.checksum() === full);
shown.value = [{ id: 5, data: other }];
app.frame();
console.log("another blob", imageState(node));
await settle();
console.log("its own image", imageState(node));
app.stop();
