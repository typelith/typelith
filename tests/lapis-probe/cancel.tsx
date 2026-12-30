import { View, press } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/native-test";

let events = "";
const app = renderNativeTest(() => <View class="h-20 w-20"
  onPointerUp={() => { events += "up "; }}
  onClick={e => { events += "click" + e.detail + " "; }}
  use={[press({ onDoublePress: () => { events += "double "; } })]} />, { width: 100, height: 100 });
app.frame();
function touch(end: number): void {
  app.touch(1, 10, 10);
  app.touch(end, 10, 10);
  app.frame();
}
touch(3);
touch(4);
app.touch(3, 10, 10);
touch(3);
touch(3);
app.stop();
if (events !== "up click1 up click1 up click2 double ") throw new Error(events);
console.log(events);
