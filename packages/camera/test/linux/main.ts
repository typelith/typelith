import { getPermission } from "@lapisui/camera";
import { openRemote } from "../../src/host/linux.js";
import { DBusTransport, Out, fds } from "@typelith/bindgen-dbus";

console.log(await getPermission());
const handle = await openRemote();
// Pass this exact portal socket to the test's GStreamer consumer via the private bus.
const transport = new DBusTransport();
const bus = { kind: "session" } as const;
const done = Promise.withResolvers<void>();
const objects = transport.exportObjects(bus, {
  call(request) {
    const out = new Out();
    if (request.member === "Remote") out.u32(handle);
    else done.resolve();
    return out.finish();
  },
});
objects.register("/camera", "interface org.lapis.TestCamera\nmethod Remote - h\nmethod Done - -\n");
console.log(transport.uniqueName(bus));
await done.promise;
fds.close(handle);
objects.close();
await transport.close();
