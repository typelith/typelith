// Built by back.test.mjs: a page over a list. The page follows the back gesture; the first Back is declined (a question the page
// would ask), the second one closes it. After that the list is the root.
import { Show, Text, View, Window, back } from "@lapisui/core";
import { signal } from "@lapisui/core/signals";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const open = signal(true), shift = signal(0);
let asked = false, moving = false, steps = 0;

function Page() {
  return <View class="absolute inset-0 bg-sky-500 flex flex-col p-8 pt-24" style={{ transform: `translateX(${shift.value}px)` }} use={back({
    onProgress: (progress, edge) => {
      if (progress > 0) steps++;
      shift.value = progress * 200;
      if (!moving) logLine("begin " + edge);
      moving = true;
    },
    onCancel: () => {
      shift.value = 0;
      logLine("cancel after " + (steps > 0 ? "progress" : "nothing"));
      moving = false;
      steps = 0;
    },
    onBack: () => {
      shift.value = 0;
      logLine((asked ? "closed" : "declined") + " after " + (steps > 0 ? "progress" : "nothing"));
      moving = false;
      steps = 0;
      if (asked) open.value = false;
      asked = true;
    },
  })}><Text class="text-lg text-white">page</Text></View>;
}

Window.open(() => <View class="w-full h-full bg-emerald-500 flex flex-col p-8 pt-24">
  <Text class="text-lg text-white">list</Text>
  <Show when={open.value}><Page/></Show>
</View>);
logLine("ready");
