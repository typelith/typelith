import { dbus } from "lith:ffi";
import { PORTAL, PORTAL_PATH } from "@typelith/bindgen-dbus/portal";

const bus = await dbus.session();
const release = Promise.withResolvers<void>();
const closes: string[] = [];
const request = "org.freedesktop.portal.Request";
let path = "";
let exportedRequest: { emit(name: "Response", code: number, results: ReadonlyMap<string, dbus.Variant>): void } | undefined;

async function handle(member: "OpenFile" | "SaveFile", parent: string, _title: string, options: Map<string, dbus.Variant>): Promise<string> {
  if (parent !== "" || path !== "") throw new Error("unexpected parent or second request");
  const token = options.get("handle_token")?.get("s");
  if (token === undefined) throw new Error("missing handle_token");
  path = PORTAL_PATH + "/request/" + (member === "SaveFile" ? "legacy" : "client") + "/" + token;
  exportedRequest = bus.export(path, request, {
    methods: {
      Close: { arguments: [], return: "", call() { closes.push(path); return new Promise<void>(() => {}); } },
    },
    signals: { Response: "ua{sv}" },
  });
  console.log(member, path);
  if (member === "SaveFile") await release.promise;
  return path;
}

bus.export(PORTAL_PATH, "org.freedesktop.portal.FileChooser", {
  methods: {
    OpenFile: { arguments: ["s", "s", "a{sv}"], return: "o", call: (p, t, o) => handle("OpenFile", p, t, o) },
    SaveFile: { arguments: ["s", "s", "a{sv}"], return: "o", call: (p, t, o) => handle("SaveFile", p, t, o) },
  },
});
bus.export("/test", "org.lapis.Test", {
  methods: {
    Closes: { arguments: [], return: "s", call: () => closes.join(",") },
    Release: { arguments: [], return: "", call() { release.resolve(); } },
    Answer: { arguments: [], return: "", call() { exportedRequest?.emit("Response", 1, new Map()); } },
  },
});
await bus.requestName(PORTAL);
console.log("ready");
