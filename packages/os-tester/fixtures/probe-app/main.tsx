import { For, Image, pinch, Show, Text, View } from "@lapisui/core";
import type { PinchState, WheelEvent } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { renderNativeTest } from "@lapisui/core/native-test";

const delivered = {
  click: 0,
  wheel: 0,
  pinch: 0,
  pinched: 0,
  pointerDown: 0,
  pointerMove: 0,
  lastDx: 0,
  lastDy: 0,
  scrolledY: 0,
  zoomScale: 1,
};
const active = signal(false);
const offset = signal(0);
const zoom = signal(1);
const mode = signal("plain");
const churn = signal("");
const deliveredText = signal("OST:" + JSON.stringify(delivered));
let churnStep = 0;

function syncDelivered() {
  deliveredText.value = "OST:" + JSON.stringify(delivered);
}

const tiles: { url: string }[] = [];
for (let i = 0; i < 12; i++) {
  tiles.push({ url: "native://os-tester/tile-" + i + "?delay=5&r=" + (20 + i * 18) });
}

// Reconcile a fresh list on every gesture while retaining the same image objects.
const strip = signal(tiles);

function setMode(value: string) {
  mode.value = value;
  offset.value = 0;
  delivered.zoomScale = 1;
  zoom.value = 1;
  syncDelivered();
}

function wheel(e: WheelEvent) {
  delivered.wheel++;
  if (mode.value === "tiles") strip.value = tiles.slice();
  delivered.lastDx = e.deltaX;
  delivered.lastDy = e.deltaY;
  delivered.scrolledY += e.deltaY;
  offset.value = (offset.value + Math.abs(e.deltaY) + Math.abs(e.deltaX)) % (mode.value === "tiles" ? tiles.length * 64 - 320 + 1 : 160);
  syncDelivered();
}

function zoomed(state: PinchState) {
  delivered.pinch++;
  delivered.pinched += state.scale / delivered.zoomScale - 1;
  zoom.value = delivered.zoomScale = state.scale;
  if (mode.value === "tiles") strip.value = tiles.slice();
  syncDelivered();
}

function App() {
  return <View class="relative w-full h-full bg-white"
    onPointerDown={() => { delivered.pointerDown++; syncDelivered(); }}
    onPointerMove={() => { delivered.pointerMove++; syncDelivered(); }}>
    <View class="absolute top-0 left-0 w-40 h-[60px]"
      style={{ backgroundColor: active.value ? "#ff2200" : "#0044ff" }}
      onClick={() => { delivered.click++; active.value = !active.value; syncDelivered(); }} />
    {/* Dedicated OS-click fixture controls (do not increment delivered.click) */}
    <View class="absolute top-0 left-[180px] w-10 h-[30px] bg-gray-200" onClick={() => setMode("plain")} />
    <View class="absolute top-0 left-[225px] w-10 h-[30px] bg-gray-200" onClick={() => setMode("tiles")} />
    <View class="absolute top-0 left-[270px] w-10 h-[30px] bg-gray-200" onClick={() => {
      churnStep++;
      churn.value = "native://os-tester/churn-" + churnStep + "?delay=60&r=" + ((churnStep * 7) % 200 + 10);
    }} />
    <View class="absolute top-0 left-[315px] w-10 h-[30px] bg-gray-200" onClick={() => { churn.value = ""; }} />
    <View class="absolute top-0 left-[360px] w-10 h-[30px] bg-gray-200" onClick={() => {
      churn.value = "native://os-tester/final?delay=5&r=190";
    }} />
    <View class="absolute right-0 top-0 size-16">
      <Show when={churn.value !== ""}><Image class="size-16" src={churn.value} /></Show>
    </View>
    <View class="absolute left-40 top-[140px] w-80 h-[200px] overflow-hidden bg-gray-100" onWheel={wheel} use={pinch({ onStart: () => { delivered.zoomScale = 1; }, onMove: zoomed })}>
      <Show when={mode.value === "tiles"}>
        <View class="absolute top-0 flex flex-row h-16" style={{ left: -offset.value }}>
          <For each={strip.value}>{tile => <Image class="size-16 shrink-0" src={tile.url} />}</For>
        </View>
      </Show>
      <View class="absolute top-20 w-24 h-5 bg-blue-600" style={{ left: offset.value }} />
      <View class="absolute bottom-0 left-0 bg-red-500"
        style={{ width: 48 * zoom.value, height: 48 * zoom.value }} />
    </View>
    <Text class="absolute left-0 bottom-0 text-xs text-gray-500">{deliveredText.value}</Text>
  </View>;
}

const app = renderNativeTest(App, { width: 640, height: 480, mode: "vsync" });
async function pump(): Promise<void> {
  for (;;) await app.frameAsync();
}
void pump();
