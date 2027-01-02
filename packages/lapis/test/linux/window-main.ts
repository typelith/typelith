// Built by ../linux.test.mjs and run under Xvfb or sway: sets the window's title, prints focus/blur/resize transitions and closes once resized.
import { View, Window } from "@lapisui/core";
import { effect } from "@lapisui/core/signals";
import { argv } from "lith:process";

const win = Window.open(w => {
  let prevActive: boolean | undefined;
  let prevSize: string | undefined;
  effect(() => {
    const active = w.active;
    if (prevActive !== undefined && active !== prevActive) {
      console.log(active ? "focus" : "blur");
      if (active) w.title = argv[2]! + " focused";
    }
    prevActive = active;
  });
  effect(() => {
    const size = `${w.innerWidth}x${w.innerHeight}`;
    if (prevSize !== undefined && size !== prevSize) {
      console.log("resize");
      w.close();
    }
    prevSize = size;
  });
  return View({});
}, { width: 320, height: 240, title: argv[2]! });
await win.opened;
console.log("ready");
await win.closed;
console.log("closed");
