import { View, Image } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
//
// <img>: a changed src loads at the start of the next frame, relayout by pixel size / aspect ratio, load / error (no bubbling), the destination rectangle of object-fit,
// one image shared per src (uploaded once), changing src, release when no node uses it, data: URIs, a path outside the sandbox is error. Node interface calls, per-frame transactions (upload /
// image / release) and events match line by line on both sides (Node only parses the header and validates the compressed stream).
import { Show } from "@lapisui/core";
import { renderNativeTest, traceNodeCalls, imageState, nodeW, nodeH, type Node } from "@lapisui/core/native-test";
import photoPng from "./images/photo.png";
import photoJpg from "./images/photo.jpg";
import alpha from "./images/alpha.png";
import progressive from "./images/progressive.jpg";
const src = signal(photoPng);
const two = signal(true);
const fit = signal("object-cover");
const log: string[] = [];
let a!: Node;
let b!: Node;
let c!: Node;
function App() {
    return (<View class="flex flex-row flex-wrap items-start gap-2 p-2 w-full h-full">
      <Image ref={el => (a = nativeNode(el))} src={src.value} onLoad={(e) => log.push("a load " + e.type + " " + ((e.target ? nativeNode(e.target) : 0) === a))} onError={(e) => log.push("a error " + e.type)} class="w-20 h-12 rounded"/>
      <Show when={two.value}>
        <Image src={photoPng} class={["w-16 h-16 border-2 p-1", fit.value]}/>
      </Show>
      <Image ref={el => (b = nativeNode(el))} src={photoJpg} onLoad={() => log.push("b load")} class="h-10"/>
      <Image ref={el => (c = nativeNode(el))} src={alpha}/>
      <Image src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" class="size-4 object-contain"/>
      <Image src="/etc/passwd" onError={() => log.push("sandbox error")}/>
      <Image src={progressive} onError={() => log.push("progressive error")}/>
      <Image class="size-6 bg-gray-200"/>
    </View>);
}
const app = renderNativeTest(App, { width: 400, height: 300, checksum: true });
// print the framebuffer checksum after each frame (Node uses the same compositor thread, so pixels are part of the comparison and of .expected)
function sum(): void {
    console.log("checksum " + app.checksum());
}
traceNodeCalls(true);
app.traceTransactions(true);
console.log("before " + imageState(a) + " " + nodeW(a) + "x" + nodeH(a) + " " + nodeW(c) + "x" + nodeH(c));
app.frame();
sum();
console.log("loaded " + imageState(a) + " b " + nodeW(b) + "x" + nodeH(b) + " c " + nodeW(c) + "x" + nodeH(c) + " " + JSON.stringify(log.splice(0)));
(fit.value = "object-contain");
app.frame();
sum();
(fit.value = "object-none");
app.frame();
sum();
(src.value = alpha);
console.log("swap " + imageState(a));
app.frame();
sum();
console.log("swapped " + imageState(a) + " " + JSON.stringify(log.splice(0)));
(two.value = false);
app.frame();
sum();
(src.value = "asset://missing");
app.frame();
sum();
console.log("missing " + imageState(a) + " " + JSON.stringify(log.splice(0)));
(src.value = photoJpg);
app.frame();
sum();
console.log("back " + imageState(a) + " " + JSON.stringify(log.splice(0)));
app.stop();
