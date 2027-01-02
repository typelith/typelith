import { dbus } from "lith:ffi";
import { getPermission } from "@lapisui/camera";
import { openRemote } from "../../src/host/linux.js";

console.log(await getPermission());
using handle = await openRemote();
// Pass this exact portal socket to the test's GStreamer consumer via the private bus.
using bus = await dbus.session();
const done = Promise.withResolvers<void>();
using _exported = bus.export("/camera", "org.lapis.TestCamera", {
  methods: {
    Remote: { arguments: [], return: "h", call: () => handle },
    Done: { arguments: [], return: "", call() { done.resolve(); } },
  },
});
console.log(bus.uniqueName);
await done.promise;
