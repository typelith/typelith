import { View, Show } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { nativeNode } from "@lapisui/core/native";
import { renderNativeTest, isValid } from "@lapisui/core/native-test";
import { presented } from "@lapisui/core/compositor";

const open = signal(true);
let node = 0, mounted = 0, exited = 0;
function Panel() {
  mounted++;
  return <View ref={el => node = nativeNode(el)}
    class="size-8 bg-blue-500 transition-opacity duration-200 ease-linear opacity-100 ending:opacity-0"/>;
}
function App() {
  return <View class="w-full h-full"><Show when={open.value} onExited={() => exited++}><Panel/></Show></View>;
}
const app = renderNativeTest(App, { width: 96, height: 96 });
app.recordTransactions(true);
function check(name: string, ok: boolean): void {
  console.log((ok ? "ok " : "FAIL ") + name);
}
function opacity(): number {
  return presented(app.groupOf(node))?.opacity ?? -1;
}
async function main(): Promise<void> {
  app.frame();
  const first = node;
  open.value = false;
  for (let i = 0; i < 6; i++) app.frame(16);
  const partial = opacity();
  check("still mounted while fading", partial > 0 && partial < 1 && isValid(first));
  open.value = true;
  // Sample at the retarget instant. The outgoing velocity survives the reversal.
  app.frame(0);
  check("reversal preserves the instance and current opacity", node === first && mounted === 1 && opacity() === partial);
  app.frame(16);
  check("outgoing velocity is continuous", opacity() < partial && opacity() > partial - 0.08);
  app.frame(96);
  check("reversed track is returning to shown", opacity() > partial && opacity() < 1);
  for (let i = 0; i < 20; i++) app.frame(16);
  check("revoked ticket cannot remove the restored panel", opacity() === 1 && exited === 0);
  open.value = false;
  let writes = 0;
  for (let i = 0; i < 20; i++) {
    app.frame(16);
    if (i > 0) writes += app.lastTransaction().filter(r => r.id === app.groupOf(first)).length;
  }
  for (let i = 0; i < 20; i++) await Promise.resolve();
  check("no per-frame UI writes", writes === 0);
  check("settled once after physical removal", !isValid(first) && exited === 1);
  app.stop();
}
void main();
