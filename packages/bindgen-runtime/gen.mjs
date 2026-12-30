// Refresh the shared D-Bus codec from the wire schema.
import { writeFileSync } from "node:fs";
import { reachable } from "../compiler/src/bindgen/closure.ts";
import { lowerDBus } from "../compiler/src/bindgen/dbus/dbus-lower.ts";
import { emitCodec } from "../compiler/src/bindgen/emit-ts.ts";
import { parseIr } from "../compiler/src/bindgen/ir.ts";

const codec = reachable(parseIr(lowerDBus([], "codec").doc), ["DBusValue"]);
writeFileSync(new URL("../bindgen-dbus/src/codec.ts", import.meta.url), emitCodec(codec));
