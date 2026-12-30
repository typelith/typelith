# @typelith/bindgen-dbus

Install this only with modules that `lith bindgen dbus` generates: it performs their D-Bus calls.

## Install

```sh
npm install @typelith/bindgen-dbus@latest @typelith/bindgen-runtime@latest
```

`lith`, the Typelith toolchain, compiles it: [Getting started](https://github.com/typelith/typelith/blob/main/docs/getting-started.md#installation) says how to install it.

## Example

Describe the interface:

```xml
<!-- peer.xml -->
<node>
  <interface name="org.freedesktop.DBus.Peer">
    <method name="GetMachineId">
      <arg name="machine_uuid" type="s" direction="out"/>
    </method>
  </interface>
</node>
```

Generate the module, and import it:

```sh
lith bindgen dbus peer.xml --roots Peer -o src/peer
```

```ts
// src/main.ts
import { DBusTransport } from "@typelith/bindgen-dbus";
import { DBUS_MEMBERS } from "./peer/linux.dbus.gen.js";
import { installTransport, Peer } from "./peer/linux.gen.js";

await using transport = new DBusTransport(DBUS_MEMBERS);
installTransport(transport);
await using bus = Peer.proxy({ kind: "session" }, "org.freedesktop.DBus", "/org/freedesktop/DBus");
console.log((await bus.getMachineId()).length > 0);
```

It asks the session bus for the ID of the machine and prints `true`.

## Platforms

Linux. More: [FFI and bindgen](https://github.com/typelith/typelith/blob/main/docs/toolchain/ffi-and-bindgen.md#lith-bindgen).
